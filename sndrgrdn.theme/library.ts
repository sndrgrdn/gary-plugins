import { Effect, Option, Schema, host as lifted } from "gary:effect";
import { basename, dirname, exists, list, read, run, runLong, type Env, type Paths } from "./env";
import { fnv1a, parsePalette, resolvePalette, type Mode, type Palette } from "./palette";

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
const omarchyRepo = "https://github.com/omacom/omarchy.git";
const omarchyBackgroundsRepo = "https://github.com/omacom/omarchy-themes-backgrounds.git";
const previewSize = 1536;
const encoder = new TextEncoder();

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
  const directories = [paths.officialThemes, paths.userThemes]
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
  addBackgrounds(`${paths.backgrounds}/${id}`, backgrounds);
  for (const { directory } of directories) addBackgrounds(`${directory}/backgrounds`, backgrounds);
  return {
    id,
    name: displayName(id),
    files,
    palette,
    mode: palette.mode === "light" ? "light" : "dark",
    backgrounds: Object.keys(backgrounds).sort().map((name) => backgrounds[name]),
  };
}

export function loadThemes(paths: Paths): Theme[] {
  const ids = new Set([...subdirectories(paths.officialThemes), ...subdirectories(paths.userThemes)]);
  return [...ids].sort().map((id) => loadTheme(paths, id)).filter((theme): theme is Theme => theme !== null);
}

export function normalizeThemeId(themes: readonly Theme[], name: string) {
  const stripped = name.replace(/<[^>]+>/g, "");
  if (themes.some((theme) => theme.id === stripped)) return stripped;
  return stripped.toLowerCase().replace(/ /g, "-");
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

export const syncBackgrounds = Effect.fn("Theme.syncBackgrounds")(function* (env: Env) {
  const { paths } = env;
  if (exists(`${paths.backgrounds}/.git`)) {
    yield* Effect.ignore(run(env, "git", ["-C", paths.backgrounds, "remote", "set-url", "origin", omarchyBackgroundsRepo]));
    yield* runLong(env, "git", ["-C", paths.backgrounds, "fetch", "--depth", "1", "origin", "HEAD"]);
    yield* runLong(env, "git", ["-C", paths.backgrounds, "reset", "--hard", "FETCH_HEAD"]);
  } else {
    const staging = `${paths.support}/backgrounds.clone`;
    yield* lifted.mkdir(paths.support);
    yield* lifted.remove(staging);
    yield* runLong(env, "git", ["clone", "--depth", "1", omarchyBackgroundsRepo, staging]);
    yield* lifted.remove(paths.backgrounds);
    yield* run(env, "mv", [staging, paths.backgrounds]);
  }
});

export const syncLibrary = Effect.fn("Theme.syncLibrary")(function* (env: Env) {
  const { paths } = env;
  if (exists(`${paths.omarchy}/.git`)) {
    yield* Effect.ignore(run(env, "git", ["-C", paths.omarchy, "remote", "set-url", "origin", omarchyRepo]));
    yield* run(env, "git", ["-C", paths.omarchy, "fetch", "--depth", "1", "--filter=blob:none", "origin", "HEAD"]);
    yield* run(env, "git", ["-C", paths.omarchy, "reset", "--hard", "FETCH_HEAD"]);
  } else {
    const staging = `${paths.support}/omarchy.clone`;
    yield* lifted.mkdir(paths.support);
    yield* lifted.remove(staging);
    yield* run(env, "git", ["clone", "--depth", "1", "--filter=blob:none", "--sparse", omarchyRepo, staging]);
    yield* run(env, "git", ["-C", staging, "sparse-checkout", "set", "themes"]);
    yield* run(env, "mv", [staging, paths.omarchy]);
  }
  yield* syncBackgrounds(env).pipe(Effect.catch((error) => lifted.log(`backgrounds failed: ${error.message}`)));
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
