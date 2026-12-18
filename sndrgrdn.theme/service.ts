import { Effect, Option, Scope, Semaphore, Stream, host as lifted, topic } from "gary:effect";
import {
  ThemeError,
  appendLog,
  basename,
  list,
  makePaths,
  parseObject,
  read,
  timestamp,
  type Env,
} from "./env";
import { heliumCommand } from "./helium";
import {
  loadState,
  loadTheme,
  loadThemes,
  migrateLegacyPaths,
  missingPristineThemes,
  normalizeThemeId,
  prunePreviews,
  removeLegacyOmarchy,
  saveState,
  syncPristine,
  warmPreviews,
  type Theme,
} from "./library";
import { createRenderer, extractPaletteLines, isHex } from "./palette";
import { applyBarAlpha, applyTarget, makeTargets, themeBarAlpha, type Applied, type Target, type TargetResult } from "./targets";

type ApplyReport = { background?: string; results: TargetResult[]; theme: string };
type Runtime = {
  env: Env;
  scope: Scope.Scope;
  lock: Semaphore.Semaphore;
  targets: readonly Target[];
};
type Lifecycle =
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Ready"; readonly runtime: Runtime; readonly activity: "idle" | "busy" };

const colorKeys = ["background", "foreground", "accent", "red", "yellow", "green", "cyan", "blue", "magenta"];

let lifecycle: Lifecycle = { _tag: "Starting" };
let themes: Theme[] = [];
const previews: Record<string, string> = {};

const requireRuntime = Effect.suspend(() =>
  lifecycle._tag === "Ready" ? Effect.succeed(lifecycle.runtime) : Effect.fail(new ThemeError({ message: "Theme is starting" })),
);

function forkIn<A, E>(rt: Runtime, effect: Effect.Effect<A, E>) {
  return Effect.asVoid(Effect.forkIn(effect, rt.scope));
}

const publish = Effect.suspend(() => {
  if (lifecycle._tag !== "Ready") return Effect.void;
  const current = loadState(lifecycle.runtime.env.paths).theme ?? null;
  return lifted.publish({
    themes: themes.map((theme) => ({
      id: theme.id,
      name: theme.name,
      mode: theme.mode,
      current: theme.id === current,
      preview: previews[theme.id] ?? null,
      colors: Object.fromEntries(colorKeys.map((key) => [key, theme.palette[key]]).filter(([, value]) => !!value && isHex(value))),
    })),
    current,
  });
});

const reload = Effect.fn("Theme.reload")(function* (rt: Runtime) {
  themes = loadThemes(rt.env.paths);
  yield* publish;
});

const syncPalette = Effect.fn("Theme.syncPalette")(function* (rt: Runtime, stateText: string | null) {
  if (!stateText) return;
  const parsed = parseObject(stateText);
  if (Option.isNone(parsed)) return;
  const id = parsed.value.theme;
  const theme = typeof id === "string" && id ? themes.find((each) => each.id === id) ?? loadTheme(rt.env.paths, id) : null;
  const source = theme?.files["colors.toml"] && read(theme.files["colors.toml"]);
  if (!theme || source == null) return yield* lifted.log(`no colors.toml for ${id}`);
  const colors = extractPaletteLines(source);
  if (colors === read(rt.env.paths.palette)) return;
  yield* lifted.writeFile(rt.env.paths.palette, colors);
  yield* lifted.log(`palette.toml follows ${id}`);
  yield* publish;
});

function enqueue<A, E>(rt: Runtime, job: Effect.Effect<A, E>) {
  return rt.lock.withPermit(
    Effect.sync(() => {
      lifecycle = { _tag: "Ready", runtime: rt, activity: "busy" };
    }).pipe(
      Effect.andThen(publish.pipe(Effect.ignore)),
      Effect.andThen(job),
      Effect.ensuring(
        Effect.sync(() => {
          lifecycle = { _tag: "Ready", runtime: rt, activity: "idle" };
        }).pipe(Effect.andThen(publish.pipe(Effect.ignore))),
      ),
    ),
  );
}

const stage = Effect.fn("Theme.stage")(function* (env: Env, theme: Theme) {
  yield* lifted.remove(env.paths.next);
  yield* lifted.mkdir(env.paths.next);
  const render = createRenderer(theme.palette);
  for (const template of env.templates) {
    const shipped = theme.files[template.name];
    yield* lifted.writeFile(`${env.paths.next}/${template.name}`, shipped ? yield* lifted.readFile(shipped) : render(template.text));
  }
});

const swapStaged = Effect.fn("Theme.swapStaged")(function* (env: Env) {
  const result = yield* lifted.exec(["/bin/sh", "-c", 'rm -rf "$1" && mv "$2" "$1"', "sh", env.paths.current, env.paths.next]);
  if (result.status !== 0) return yield* new ThemeError({ message: result.stderr.trim() || "could not move the staged theme into place" });
});

const apply = Effect.fn("Theme.apply")(function* (rt: Runtime, theme: Theme) {
  const { paths } = rt.env;
  const state = loadState(paths);
  let background: string | null = null;
  if (theme.backgrounds.length) {
    const remembered = state.backgrounds[theme.id];
    const index =
      state.theme === theme.id
        ? ((remembered ?? -1) + 1) % theme.backgrounds.length
        : Math.min(remembered ?? 0, theme.backgrounds.length - 1);
    state.backgrounds[theme.id] = index;
    background = theme.backgrounds[index];
  }

  yield* stage(rt.env, theme);
  yield* swapStaged(rt.env);
  yield* saveState(paths, { backgrounds: state.backgrounds, theme: theme.id });

  const applied: Applied = { theme, background, notes: [] };
  const results = yield* Effect.forEach(rt.targets, (target) => applyTarget(target, applied), { concurrency: "unbounded" });

  yield* appendLog(paths, [
    `${timestamp()} ${theme.id} background=${background ? basename(background) : "none"}`,
    ...applied.notes,
    ...results.map((result) =>
      result.status === "skipped"
        ? `  skip   ${result.target}: not installed`
        : result.status === "failed"
          ? `  FAILED ${result.target}: ${result.message}`
          : `  ok     ${result.target}`,
    ),
  ]);
  for (const result of results) {
    if (result.status === "failed") yield* lifted.log(`${result.target} failed: ${result.message}`);
  }
  const report: ApplyReport = background ? { background: basename(background), results, theme: theme.id } : { results, theme: theme.id };
  return report;
});

const showBackground = Effect.fn("Theme.showBackground")(function* (rt: Runtime, step: number) {
  const { paths } = rt.env;
  const state = loadState(paths);
  const id = state.theme;
  const theme = id ? loadTheme(paths, id) : null;
  if (!id || !theme) return yield* new ThemeError({ message: "no theme applied yet" });
  if (!theme.backgrounds.length) return yield* new ThemeError({ message: `${theme.name} has no backgrounds` });
  const count = theme.backgrounds.length;
  const index = ((((state.backgrounds[id] ?? 0) + step) % count) + count) % count;
  const background = theme.backgrounds[index];
  state.backgrounds[id] = index;
  yield* saveState(paths, { backgrounds: state.backgrounds, theme: id });
  yield* forkIn(rt, appendLog(paths, [`${timestamp()} ${id} background=${basename(background)}`]).pipe(Effect.ignore));
  yield* forkIn(rt, lifted.wallpaper.set(background).pipe(Effect.catch((error) => lifted.log(`Background failed: ${error.message}`))));
  return { background: basename(background), current: id };
});

const followWorkspace = Effect.fn("Theme.followWorkspace")(
  function* (rt: Runtime) {
    const state = loadState(rt.env.paths);
    const id = state.theme;
    const index = id === undefined ? undefined : state.backgrounds[id];
    const background = index === undefined ? undefined : themes.find((each) => each.id === id)?.backgrounds[index];
    if (!background) return;
    const wallpapers = yield* lifted.wallpaper.get();
    if (wallpapers.some((each) => each.path !== background)) yield* lifted.wallpaper.set(background);
  },
  Effect.catch((error) => lifted.log(`wallpaper follow failed: ${error.message}`)),
);

const choose = Effect.fn("Theme.choose")(function* (rt: Runtime, name: string) {
  yield* reload(rt);
  const id = normalizeThemeId(themes, name);
  const theme = themes.find((each) => each.id === id);
  if (!theme) return yield* new ThemeError({ message: `no theme named ${name}` });
  const report = yield* enqueue(rt, Effect.suspend(() => apply(rt, loadTheme(rt.env.paths, theme.id) ?? theme))).pipe(
    Effect.tapError((error) => lifted.log(`Apply failed: ${error.message}`)),
  );
  return { report };
});

const updateLibrary = Effect.fn("Theme.update")(function* (rt: Runtime) {
  yield* enqueue(rt, syncPristine(rt.env)).pipe(
    Effect.tapError((error) => lifted.log(`Update failed: ${error.message}`)),
    Effect.ensuring(
      reload(rt).pipe(
        Effect.ignore,
        Effect.andThen(forkIn(rt, warmPreviews(rt.env.paths, themes, previews, publish.pipe(Effect.ignore)).pipe(Effect.ignore))),
      ),
    ),
  );
  return { themes: themes.length };
});

const changeBackground = Effect.fn("Theme.changeBackground")(function* (rt: Runtime, step: number): Effect.fn.Return<Gary.Json> {
  if (lifecycle._tag === "Ready" && lifecycle.activity === "busy") {
    yield* forkIn(rt, enqueue(rt, showBackground(rt, step)).pipe(Effect.catch((error) => lifted.log(`Background failed: ${error.message}`))));
    return { queued: step > 0 ? "next" : "previous" };
  }
  return yield* showBackground(rt, step).pipe(Effect.catch((error) => Effect.succeed({ error: error.message })));
});

const initialize = Effect.fn("Theme.initialize")(function* () {
  const scope = yield* Effect.scope;
  const printenv = yield* lifted.exec(["/usr/bin/printenv", "HOME"]);
  const home = printenv.stdout.trim();
  const paths = makePaths(home);
  yield* migrateLegacyPaths(home, paths);
  yield* removeLegacyOmarchy(paths);
  const searchPath = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    `${home}/.local/bin`,
    `${home}/.hunk/bin`,
    `${home}/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS`,
  ];
  const templates = yield* Effect.forEach(
    (list("templates") ?? []).filter((entry) => entry.name.endsWith(".tpl")),
    (entry) => Effect.map(lifted.readFile(`templates/${entry.name}`), (text) => ({ name: entry.name.slice(0, -4), text })),
  );
  const env: Env = { home, paths, searchPath, templates };
  const lock = yield* Semaphore.make(1);
  const rt: Runtime = { env, scope, lock, targets: makeTargets(env, scope, new Set()) };
  lifecycle = { _tag: "Ready", runtime: rt, activity: "idle" };
  const started = Date.now();
  yield* reload(rt);
  yield* prunePreviews(paths, themes);
  yield* lifted.log(`loaded ${themes.length} themes in ${Date.now() - started} ms`);
  return rt;
});

const start = Effect.gen(function* () {
  const rt = yield* initialize();
  const { paths } = rt.env;

  if (!themes.length) yield* forkIn(rt, updateLibrary(rt).pipe(Effect.ignore));
  const missingPristine = missingPristineThemes(paths);
  if (themes.length && missingPristine.length) {
    yield* forkIn(
      rt,
      Effect.gen(function* () {
        yield* syncPristine(rt.env, missingPristine);
        yield* reload(rt);
        yield* warmPreviews(
          paths,
          themes.filter((theme) => missingPristine.some(({ id }) => id === theme.id)),
          previews,
          publish.pipe(Effect.ignore),
        );
      }).pipe(Effect.catch((error) => lifted.log(`pristine themes failed: ${error.message}`))),
    );
  }

  yield* syncPalette(rt, read(paths.state));
  const current = loadState(paths).theme;
  const theme = current ? themes.find((each) => each.id === current) ?? loadTheme(paths, current) : null;
  const alpha = theme ? themeBarAlpha(theme) : null;
  if (theme && alpha !== null && alpha !== 1) {
    yield* forkIn(
      rt,
      Effect.delay(applyBarAlpha(rt.env, alpha), "1 second").pipe(
        Effect.catch((error) => lifted.log(`bar opacity failed: ${error.message}`)),
      ),
    );
  }

  yield* forkIn(rt, warmPreviews(paths, themes, previews, publish.pipe(Effect.ignore)).pipe(Effect.ignore));

  const watchState = lifted.watchFile(paths.state).pipe(
    Stream.runForEach((text) =>
      syncPalette(rt, text).pipe(
        Effect.andThen(publish),
        Effect.catch((error) => lifted.log(`palette sync failed: ${error.message}`)),
      ),
    ),
    Effect.catch((error) => lifted.log(`state watch failed: ${error.message}`)),
  );

  const watchWorkspaces = Stream.merge(topic("sndrgrdn.wm"), topic("sndrgrdn.dinky")).pipe(
    Stream.map((value) => value.displays.map((display) => display.workspaces.find((each) => each.focused)?.number ?? "").join(",")),
    Stream.changes,
    Stream.drop(1),
    Stream.runForEach(() => followWorkspace(rt)),
  );

  yield* Effect.all([watchState, watchWorkspaces], { concurrency: "unbounded" });
}).pipe(Effect.catch((error) => lifted.log(`start failed: ${error.message}`)));

export default {
  effect: start,

  onHotkey(id) {
    if (lifecycle._tag !== "Ready") return;
    const rt = lifecycle.runtime;
    if (id === "picker") {
      return lifted.toggle().pipe(
        Effect.andThen(Effect.delay(reload(rt), "500 millis")),
        Effect.catch((error) => lifted.log(`picker hotkey failed: ${error.message}`)),
      );
    }
    if (id === "background") {
      return Effect.asVoid(changeBackground(rt, 1));
    }
  },

  methods: {
    list: () =>
      requireRuntime.pipe(
        Effect.flatMap((rt) =>
          reload(rt).pipe(
            Effect.map(() => {
              const current = loadState(rt.env.paths).theme;
              return { themes: themes.map((theme) => ({ current: theme.id === current, id: theme.id, mode: theme.mode, name: theme.name })) };
            }),
          ),
        ),
      ),
    current: () =>
      requireRuntime.pipe(
        Effect.map((rt): Gary.Json => {
          const state = loadState(rt.env.paths);
          const id = state.theme;
          if (!id) return { error: "no theme applied yet" };
          const backgrounds = themes.find((theme) => theme.id === id)?.backgrounds ?? [];
          const index = state.backgrounds[id];
          const shown = index !== undefined ? backgrounds[index] : undefined;
          return shown ? { background: basename(shown), current: id } : { current: id };
        }),
      ),
    set: (...words: string[]) =>
      requireRuntime.pipe(
        Effect.flatMap((rt) =>
          words.length ? choose(rt, words.join(" ")) : Effect.fail(new ThemeError({ message: "usage: set <theme>" })),
        ),
      ),
    background: (direction = "next") =>
      requireRuntime.pipe(
        Effect.flatMap((rt) => {
          if (direction !== "next" && direction !== "previous") {
            return Effect.succeed({ error: "usage: background [next | previous]" });
          }
          return changeBackground(rt, direction === "next" ? 1 : -1);
        }),
      ),
    update: () => requireRuntime.pipe(Effect.flatMap((rt) => updateLibrary(rt))),
    helium: (...words: string[]) => requireRuntime.pipe(Effect.flatMap((rt) => heliumCommand(words[0] ?? "status", rt.scope))),
    picker: () =>
      requireRuntime.pipe(
        Effect.flatMap((rt) =>
          lifted.show().pipe(
            Effect.andThen(forkIn(rt, Effect.delay(reload(rt), "500 millis").pipe(Effect.ignore))),
            Effect.as({}),
          ),
        ),
      ),
  },
} satisfies Gary.Service;
