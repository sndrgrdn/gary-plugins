import { Effect, Option, Schema, host as lifted } from "gary:effect";
import { basename, dirname, exists, list, read, run, runLong, type Env, type Paths } from "./env";
import { fnv1a, parsePalette, resolvePalette, type Mode, type Palette } from "./palette";
import { pristineThemes, type PristineTheme } from "./pristine";

export type Theme = {
  id: string;
  name: string;
  files: Record<string, string>;
  palette: Palette;
  mode: Mode;
  backgrounds: string[];
};

export type ThemeState = {
  backgrounds: Record<string, number>;
  theme?: string;
};

const StateFile = Schema.Struct({
  backgrounds: Schema.Record(Schema.String, Schema.Int),
  theme: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const parseState = Schema.decodeUnknownOption(Schema.fromJsonString(StateFile));

const imageExtensions = new Set(["jpg", "jpeg", "png", "gif", "bmp", "webp", "heic"]);
const previewSize = 1536;
const encoder = new TextEncoder();
const pristineNames = new Map(pristineThemes.map((theme) => [theme.id, theme.name]));

function subdirectories(path: string) {
  return (list(path) ?? [])
    .filter((entry) => entry.type === "directory" || (entry.type === "link" && list(`${path}/${entry.name}`) !== null))
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith("."));
}

function addBackgrounds(directory: string, into: Record<string, string>) {
  for (const entry of list(directory) ?? []) {
    const dot = entry.name.lastIndexOf(".");
    if (dot > 0 && imageExtensions.has(entry.name.slice(dot + 1).toLowerCase())) {
      into[entry.name] = `${directory}/${entry.name}`;
    }
  }
}

function displayName(id: string) {
  return id
    .split("-")
    .map((word) => (word && word[0] !== word[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word))
    .join(" ");
}

export function loadTheme(paths: Paths, id: string): Theme | null {
  const directories = [paths.pristineThemes, paths.userThemes]
    .map((root) => `${root}/${id}`)
    .map((directory) => ({ directory, entries: list(directory) }))
    .filter((each): each is { directory: string; entries: Gary.FileEntry[] } => each.entries !== null);
  const files: Record<string, string> = {};
  for (const { directory, entries } of directories) {
    for (const entry of entries) files[entry.name] = `${directory}/${entry.name}`;
  }
  const colors = files["colors.toml"] && read(files["colors.toml"]);
  if (colors == null) return null;
  const lightMode = directories.some(({ entries }) => entries.some((entry) => entry.name === "light.mode"));
  const palette = resolvePalette(parsePalette(colors), lightMode);

  const backgrounds: Record<string, string> = {};
  for (const { directory } of directories) addBackgrounds(`${directory}/backgrounds`, backgrounds);
  return {
    id,
    name: pristineNames.get(id) ?? displayName(id),
    files,
    palette,
    mode: palette.mode === "light" ? "light" : "dark",
    backgrounds: Object.keys(backgrounds).sort().map((name) => backgrounds[name]),
  };
}

export function loadThemes(paths: Paths): Theme[] {
  const ids = new Set([...subdirectories(paths.pristineThemes), ...subdirectories(paths.userThemes)]);
  return [...ids]
    .sort()
    .map((id) => loadTheme(paths, id))
    .filter((theme): theme is Theme =>
      theme !== null && (!!theme.files["preview.png"] || theme.backgrounds.length > 0),
    );
}

export function normalizeThemeId(themes: readonly Theme[], name: string) {
  const stripped = name.replace(/<[^>]+>/g, "").trim();
  if (themes.some((theme) => theme.id === stripped)) return stripped;
  const folded = stripped.toLowerCase();
  const byName = themes.find((theme) => theme.name.toLowerCase() === folded);
  if (byName) return byName.id;
  return folded.replace(/ /g, "-");
}

export function loadState(paths: Paths): ThemeState {
  const parsed = parseState(read(paths.state) ?? "");
  if (Option.isNone(parsed)) return { backgrounds: {} };
  const { backgrounds, theme } = parsed.value;
  return theme ? { backgrounds: { ...backgrounds }, theme } : { backgrounds: { ...backgrounds } };
}

export function saveState(paths: Paths, state: ThemeState) {
  return Effect.andThen(lifted.mkdir(paths.support), lifted.writeFile(paths.state, JSON.stringify(state)));
}

const moveLegacyPath = Effect.fn("Theme.moveLegacyPath")(function* (from: string, to: string) {
  if (exists(to) || !exists(from)) return;
  yield* lifted.mkdir(dirname(to));
  const result = yield* lifted.exec(["/bin/mv", from, to]);
  yield* lifted.log(result.status === 0 ? `moved ${from} to ${to}` : `could not move ${from}: ${result.stderr.trim()}`);
});

export const migrateLegacyPaths = Effect.fn("Theme.migrate")(function* (home: string, paths: Paths) {
  yield* moveLegacyPath(`${home}/Library/Application Support/Theme Switcher`, paths.support);
  yield* moveLegacyPath(`${home}/.config/theme-switcher/themes`, paths.userThemes);
  yield* moveLegacyPath(`${home}/Library/Caches/sndrgrdn.theme/previews`, paths.previews);
});

export const removeLegacyOmarchy = Effect.fn("Theme.removeLegacyOmarchy")(function* (paths: Paths) {
  const legacy = [
    `${paths.support}/omarchy`,
    `${paths.support}/backgrounds`,
    `${paths.support}/omarchy.clone`,
    `${paths.support}/backgrounds.clone`,
  ];
  for (const path of legacy) {
    if (!exists(path)) continue;
    yield* lifted.remove(path);
    yield* lifted.log(`removed ${path}`);
  }
});

export const prunePreviews = Effect.fn("Theme.prunePreviews")(function* (paths: Paths, themes: readonly Theme[]) {
  if (!themes.length) return;
  for (const entry of list(paths.previews) ?? []) {
    const known = themes.some(
      (theme) =>
        entry.name.startsWith(`${theme.id}-`) && /^[0-9a-f]+\.jpg$/.test(entry.name.slice(theme.id.length + 1)),
    );
    if (!known) yield* lifted.remove(`${paths.previews}/${entry.name}`);
  }
});

const pristineSparsePaths = ["/colors.toml", "/preview.png", "/backgrounds/*.webp"];

export function missingPristineThemes(paths: Paths) {
  return pristineThemes.filter(({ id }) => !exists(`${paths.pristineThemes}/${id}/colors.toml`));
}

const syncPristineTheme = Effect.fn("Theme.syncPristineTheme")(function* (env: Env, theme: PristineTheme) {
  const { paths } = env;
  const directory = `${paths.pristineThemes}/${theme.id}`;
  if (exists(`${directory}/.git`)) {
    yield* Effect.ignore(run(env, "git", ["-C", directory, "remote", "set-url", "origin", theme.repo]));
    yield* run(env, "git", ["-C", directory, "fetch", "--depth", "1", "origin", "HEAD"]);
    yield* run(env, "git", ["-C", directory, "reset", "--hard", "FETCH_HEAD"]);
    yield* run(env, "git", ["-C", directory, "sparse-checkout", "set", "--no-cone", ...pristineSparsePaths]);
    return;
  }
  const staging = `${paths.support}/pristine-${theme.id}.clone`;
  yield* lifted.mkdir(paths.support);
  yield* lifted.mkdir(paths.pristineThemes);
  yield* lifted.remove(staging);
  yield* runLong(env, "git", ["clone", "--depth", "1", "--filter=blob:none", "--sparse", theme.repo, staging]);
  yield* run(env, "git", ["-C", staging, "sparse-checkout", "set", "--no-cone", ...pristineSparsePaths]);
  yield* lifted.remove(directory);
  yield* run(env, "mv", [staging, directory]);
});

export const syncPristine = Effect.fn("Theme.syncPristine")(function* (
  env: Env,
  themes: readonly PristineTheme[] = pristineThemes,
) {
  yield* lifted.mkdir(env.paths.support);
  yield* lifted.mkdir(env.paths.pristineThemes);
  yield* Effect.forEach(
    themes,
    (theme) =>
      syncPristineTheme(env, theme).pipe(
        Effect.catch((error) => lifted.log(`pristine ${theme.id} failed: ${error.message}`)),
      ),
    { concurrency: 4, discard: true },
  );
});

export const warmPreviews = Effect.fn("Theme.warmPreviews")(function* (
  paths: Paths,
  themes: readonly Theme[],
  previews: Record<string, string>,
  onUpdate: Effect.Effect<void>,
) {
  yield* lifted.mkdir(paths.previews);
  const cached = new Set((list(paths.previews) ?? []).map((entry) => entry.name));
  const pending = themes
    .map((theme) => {
      const source = theme.files["preview.png"] ?? theme.backgrounds[0];
      if (!source) return null;
      const size = list(dirname(source))?.find((entry) => entry.name === basename(source))?.size ?? 0;
      const hash = fnv1a(encoder.encode(`${source}|${size}|${previewSize}`));
      return { id: theme.id, source, file: `${theme.id}-${hash.toString(16)}.jpg` };
    })
    .filter((each): each is { id: string; source: string; file: string } => each !== null);

  const make = Effect.fnUntraced(function* (each: { id: string; source: string; file: string }) {
    if (!cached.has(each.file)) {
      for (const stale of cached) {
        if (stale.startsWith(`${each.id}-`) && /^[0-9a-f]+\.jpg$/.test(stale.slice(each.id.length + 1))) {
          yield* lifted.remove(`${paths.previews}/${stale}`);
        }
      }
      const result = yield* lifted.exec([
        "/usr/bin/sips",
        "-s",
        "format",
        "jpeg",
        "-s",
        "formatOptions",
        "85",
        "-Z",
        String(previewSize),
        each.source,
        "--out",
        `${paths.previews}/${each.file}`,
      ]);
      if (result.status !== 0) return yield* lifted.log(`preview for ${each.id} failed: ${result.stderr.trim()}`);
    }
    previews[each.id] = `${paths.previews}/${each.file}`;
  });
  yield* Effect.forEach(pending, (each) => Effect.andThen(make(each), onUpdate), { discard: true });
});
