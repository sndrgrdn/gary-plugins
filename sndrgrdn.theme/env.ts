import { Effect, Option, Schema, Stream, host as lifted } from "gary:effect";
import { setJSONString } from "./palette";

export class ThemeError extends Schema.TaggedError<ThemeError>()("ThemeError", { message: Schema.String }) {}

export type Template = { name: string; text: string };
export type Paths = ReturnType<typeof makePaths>;
export type Env = {
  home: string;
  paths: Paths;
  searchPath: readonly string[];
  templates: readonly Template[];
};

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
export const isObject = Schema.is(JsonObject);
export const parseObject = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject));
export const parseRegistry = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(JsonObject)));

export function makePaths(home: string) {
  const support = `${home}/Library/Application Support/Gary/theme`;
  return {
    support,
    omarchy: `${support}/omarchy`,
    backgrounds: `${support}/backgrounds`,
    officialThemes: `${support}/omarchy/themes`,
    userThemes: `${home}/.config/gary/themes`,
    current: `${support}/current`,
    next: `${support}/next`,
    state: `${support}/state.json`,
    backups: `${support}/backups`,
    log: `${support}/apply.log`,
    palette: `${home}/.config/gary/palette.toml`,
    previews: `${home}/Library/Caches/Gary/theme/previews`,
  };
}

export function field(value: unknown, key: string): unknown {
  return isObject(value) ? value[key] : undefined;
}

export function dirname(path: string) {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

export function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function list(path: string): Gary.FileEntry[] | null {
  try {
    return host.list(path);
  } catch {
    return null;
  }
}

export function exists(path: string) {
  return list(dirname(path))?.some((entry) => entry.name === basename(path)) ?? false;
}

export function read(path: string): string | null {
  try {
    return host.readFile(path);
  } catch {
    return null;
  }
}

export function currentFile(paths: Paths, name: string) {
  return `${paths.current}/${name}`;
}

export function timestamp() {
  return new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, " +0000");
}

export const which = Effect.fn("Theme.which")(function* (env: Env, command: string) {
  if (command.startsWith("/")) {
    return (yield* lifted.exec(["/bin/test", "-x", command])).status === 0 ? command : null;
  }
  const found = yield* lifted.exec([
    "/bin/sh",
    "-c",
    'for d in "$@"; do [ -f "$d/$0" ] && [ -x "$d/$0" ] && { echo "$d/$0"; exit 0; }; done; exit 1',
    command,
    ...env.searchPath,
  ]);
  return found.status === 0 ? found.stdout.trim() : null;
});

export function onPath(env: Env, command: string) {
  return Effect.map(which(env, command), (found) => found !== null);
}

export const run = Effect.fn("Theme.run")(function* (env: Env, command: string, args: string[]) {
  const executable = yield* which(env, command);
  if (!executable) return yield* new ThemeError({ message: `${command} not found` });
  const result = yield* lifted.exec(["/usr/bin/env", `PATH=${env.searchPath.join(":")}`, executable, ...args]);
  const text = (result.stdout + result.stderr).trim();
  if (result.status !== 0) return yield* new ThemeError({ message: `${command} ${args[0] ?? ""} exited ${result.status}: ${text}` });
  return text;
});

export const runLong = Effect.fn("Theme.runLong")(function* (env: Env, command: string, args: string[]) {
  const executable = yield* which(env, command);
  if (!executable) return yield* new ThemeError({ message: `${command} not found` });
  yield* lifted.spawn([executable, ...args]).pipe(Stream.runDrain);
});

export const signal = Effect.fn("Theme.signal")(function* (name: string, process: string, onlyWithTerminal = false) {
  const ps = yield* lifted.exec(["/bin/ps", "-axo", "pid=,tty=,ucomm="]);
  const pids = ps.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([pid, tty, comm]) => pid && comm === process && (!onlyWithTerminal || tty !== "??"))
    .map(([pid]) => pid);
  if (pids.length) yield* lifted.exec(["/bin/kill", `-${name}`, ...pids]);
});

export function appendLog(paths: Paths, lines: string[]) {
  return lifted.exec(["/bin/sh", "-c", 'printf "%s" "$1" >> "$2"', "sh", lines.map((line) => line + "\n").join(""), paths.log]);
}

export const realpath = Effect.fn("Theme.realpath")(function* (path: string) {
  const result = yield* lifted.exec(["/usr/bin/realpath", path]);
  return result.status === 0 ? result.stdout.trim() : path;
});

export const backUp = Effect.fn("Theme.backUp")(function* (paths: Paths, path: string) {
  const backup = `${paths.backups}/${path.replace(/\//g, "%")}`;
  if (!exists(path) || exists(backup)) return;
  yield* lifted.mkdir(paths.backups);
  const copied = yield* lifted.exec(["/bin/cp", path, backup]);
  if (copied.status !== 0) return yield* new ThemeError({ message: copied.stderr.trim() });
});

export const writeWithBackup = Effect.fn("Theme.write")(function* (paths: Paths, text: string, path: string) {
  const target = exists(path) ? yield* realpath(path) : path;
  yield* lifted.mkdir(dirname(target));
  yield* backUp(paths, target);
  yield* lifted.writeFile(target, text);
});

export function copyCurrent(paths: Paths, name: string, destination: string) {
  return lifted.readFile(currentFile(paths, name)).pipe(Effect.flatMap((text) => writeWithBackup(paths, text, destination)));
}

export const publishStaged = Effect.fn("Theme.publishStaged")(function* (
  paths: Paths,
  stagingName: string,
  destination: string,
  content: string,
) {
  const staging = `${paths.support}/${stagingName}`;
  yield* lifted.mkdir(paths.support);
  yield* lifted.mkdir(dirname(destination));
  yield* lifted.writeFile(staging, content.endsWith("\n") ? content : content + "\n");
  const moved = yield* lifted.exec(["/bin/mv", "-f", staging, destination]);
  if (moved.status !== 0) return yield* new ThemeError({ message: moved.stderr.trim() || `could not publish ${destination}` });
});

export const setJSONSetting = Effect.fn("Theme.setJSONSetting")(function* (
  paths: Paths,
  settingsFile: string,
  key: string,
  value: string,
) {
  const text = read(settingsFile) ?? "{\n}\n";
  const updated = setJSONString(key, value, text);
  if (Option.getOrUndefined(parseObject(updated))?.[key] !== value) {
    return yield* new ThemeError({ message: `could not set ${key} in ${settingsFile}` });
  }
  if (updated !== text) yield* writeWithBackup(paths, updated, settingsFile);
});
