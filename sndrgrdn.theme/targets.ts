import { Effect, Option, Schema, Scope, Stream, host as lifted } from "gary:effect";
import type { HostError } from "gary:effect";
import {
  ThemeError,
  backUp,
  basename,
  copyCurrent,
  currentFile,
  dirname,
  exists,
  field,
  isObject,
  onPath,
  parseObject,
  parseRegistry,
  publishStaged,
  read,
  realpath,
  run,
  setJSONSetting,
  signal,
  writeWithBackup,
  type Env,
} from "./env";
import { HeliumError, heliumTarget } from "./helium";
import type { Theme } from "./library";
import { fnv1a, parseBarAlpha, prettyJSON, setJSONString } from "./palette";

export type TargetResult = { message?: string; status: "applied" | "skipped" | "failed"; target: string };
export type Applied = { theme: Theme; background: string | null; notes: string[] };
export type Failed = ThemeError | HeliumError | HostError;
export type Target = {
  name: string;
  installed: Effect.Effect<boolean, HostError>;
  apply(applied: Applied): Effect.Effect<void, Failed>;
};

const JsonRpcResponse = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.optionalKey(Schema.Unknown),
  }),
);
const encoder = new TextEncoder();

export function themeBarAlpha(theme: Theme): number | null {
  const path = theme.files["shell.toml"];
  const text = path ? read(path) : null;
  return text ? parseBarAlpha(text) : null;
}

export const applyBarAlpha = Effect.fn("Theme.applyBarAlpha")(function* (env: Env, alpha: number) {
  if (!(yield* onPath(env, "gary"))) return;
  yield* run(env, "gary", ["applyTheme", JSON.stringify({ bar: { "background-alpha": alpha } })]);
});

function garyConfigured(home: string, key: string): unknown {
  return field(Option.getOrElse(parseObject(read(`${home}/.config/gary/theme.json`) ?? ""), () => ({})), key);
}

function garyRadii(home: string) {
  const radius = garyConfigured(home, "radius");
  const size = (key: string, fallback: number) => {
    const value = field(radius, key);
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  return { control: size("control", 6), surface: size("surface", 12) };
}

function garyFonts(home: string) {
  const fonts = garyConfigured(home, "fonts");
  const family = (name: string) => {
    const value = field(field(fonts, name), "family");
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (trimmed === "" || trimmed === "system") return null;
    if (trimmed === "monospaced") return "monospace";
    return `"${trimmed.replace(/["'\\]/g, "")}", monospace`;
  };
  return { body: family("body"), mono: family("mono") };
}

function t3CodePrelude(home: string) {
  const { control, surface } = garyRadii(home);
  const { body, mono } = garyFonts(home);
  const variables = [
    `--omarchy-radius: ${surface}px`,
    `--omarchy-control-radius: ${control}px`,
    "--radius: var(--omarchy-radius)",
  ];
  if (body) variables.push(`--font-sans: ${body}`, "--default-font-family: var(--font-sans)");
  if (mono ?? body) variables.push(`--font-mono: ${mono ?? body}`);
  const css = [`:root { ${variables.join("; ")}; }`];
  if (body) css.push("html, body { font-family: var(--font-sans) !important; }");
  if (surface === 0) css.push("*, *::before, *::after { border-radius: 0 !important; }");
  return css.join("\n");
}

function t3CodeTarget(env: Env): Target {
  const selectTheme = Effect.fn("Theme.t3CodeSelect")(function* () {
    const settings = `${env.home}/.t3/userdata/settings.json`;
    const text = read(settings) ?? "{\n}\n";
    const parsed = parseObject(text);
    if (Option.isNone(parsed)) return yield* new ThemeError({ message: `could not parse ${settings}` });
    if (parsed.value.defaultTheme === "omarchy") return;
    const stamped = setJSONString("defaultTheme", "omarchy", text);
    const updated = setJSONString("defaultThemeSetAt", new Date().toISOString(), stamped);
    if (Option.getOrUndefined(parseObject(updated))?.defaultTheme !== "omarchy") {
      return yield* new ThemeError({ message: `could not set the theme in ${settings}` });
    }
    yield* writeWithBackup(env.paths, updated, settings);
  });

  return {
    name: "T3 Code",
    installed: Effect.sync(() => exists(`${env.home}/.t3/userdata`)),
    apply: Effect.fn("Theme.t3Code")(function* ({ notes }: Applied) {
      const palette = read(currentFile(env.paths, "t3code.json"));
      if (palette === null) return yield* new ThemeError({ message: "the staged theme has no t3code.json" });
      const chrome = read(currentFile(env.paths, "t3code.css")) ?? "";
      if (palette.includes("{{") || chrome.includes("{{")) {
        notes.push("  note   T3 Code: the theme has unresolved colors, so its previous palette stays");
        return;
      }
      const parsed = parseObject(palette);
      if (Option.isNone(parsed)) return yield* new ThemeError({ message: "the staged t3code.json is not a JSON object" });
      const shipped = typeof parsed.value.css === "string" ? parsed.value.css : "";
      const theme = {
        ...parsed.value,
        css: [t3CodePrelude(env.home), chrome, shipped].filter((part) => part !== "").join("\n"),
      };
      yield* publishStaged(env.paths, "t3code.json.staging", `${env.home}/.t3/userdata/themes/omarchy.json`, prettyJSON(theme));
      yield* selectTheme();
    }),
  };
}

function superegoTarget(env: Env): Target {
  const setLive = Effect.fn("Theme.superegoLive")(function* (socketPath: string) {
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "app.settings.set",
      params: { key: "app.theme", value: "omarchy" },
    });
    const line = yield* lifted
      .spawn([
        "/bin/sh",
        "-c",
        '[ -S "$2" ] || exit 2; { printf "%s\\n" "$1"; sleep 3; } | /usr/bin/nc -U "$2"',
        "sh",
        payload,
        socketPath,
      ])
      .pipe(
        Stream.runHead,
        Effect.timeoutOption("3 seconds"),
        Effect.catchTag("HostError", () => Effect.succeed(Option.none<Option.Option<string>>())),
      );
    const reply = Option.flatten(line);
    if (Option.isNone(reply)) return false;
    const parsed = Schema.decodeUnknownOption(JsonRpcResponse)(reply.value);
    if (Option.isNone(parsed)) {
      return yield* new ThemeError({ message: `unexpected Superego socket reply: ${reply.value}` });
    }
    if (parsed.value.error !== undefined) {
      return yield* new ThemeError({ message: `Superego rejected app.settings.set: ${JSON.stringify(parsed.value.error)}` });
    }
    return true;
  });

  const selectTheme = Effect.fn("Theme.superegoSelect")(function* () {
    const settings = `${env.home}/.superego/app-settings.json`;
    const text = read(settings) ?? "{\n}\n";
    const parsed = parseObject(text);
    if (Option.isNone(parsed)) return yield* new ThemeError({ message: `could not parse ${settings}` });
    if (parsed.value["app.theme"] === "omarchy") return;
    if (exists(settings)) yield* backUp(env.paths, yield* realpath(settings));
    if (yield* setLive(`${env.home}/.superego/superego-app.sock`)) return;
    yield* setJSONSetting(env.paths, settings, "app.theme", "omarchy");
  });

  return {
    name: "Superego",
    installed: Effect.sync(() => exists(`${env.home}/.superego`)),
    apply: Effect.fn("Theme.superego")(function* ({ notes }: Applied) {
      const palette = read(currentFile(env.paths, "superego.json"));
      if (palette === null) return yield* new ThemeError({ message: "the staged theme has no superego.json" });
      if (palette.includes("{{")) {
        notes.push("  note   Superego: the theme has unresolved colors, so its previous palette stays");
        return;
      }
      if (Option.isNone(parseObject(palette))) {
        return yield* new ThemeError({ message: "the staged superego.json is not a JSON object" });
      }
      yield* publishStaged(env.paths, "superego.json.staging", `${env.home}/.superego/themes/omarchy.json`, palette);
      yield* selectTheme();
    }),
  };
}

function cursorTarget(env: Env, failedInstalls: Set<string>): Target {
  const settings = `${env.home}/Library/Application Support/Cursor/User/settings.json`;
  const extensions = `${env.home}/.cursor/extensions`;
  const generatedName = "omarchy-theme";
  const generatedID = "local.omarchy-theme";
  const registry = () => Option.getOrElse(parseRegistry(read(`${extensions}/extensions.json`) ?? ""), () => []);
  const obsolete = () => ({ ...Option.getOrElse(parseObject(read(`${extensions}/.obsolete`) ?? ""), () => ({})) });

  const isInstalled = (id: string) => {
    const gone = obsolete();
    return registry().some((entry) => {
      const entryID = field(entry.identifier, "id");
      if (typeof entryID !== "string" || entryID.toLowerCase() !== id.toLowerCase()) return false;
      const locationPath = field(entry.location, "path") ?? field(entry.location, "fsPath");
      const relative =
        typeof entry.relativeLocation === "string"
          ? entry.relativeLocation
          : typeof locationPath === "string"
            ? basename(locationPath.replace(/\/+$/, ""))
            : "";
      return relative !== "" && !(relative in gone) && exists(`${extensions}/${relative}`);
    });
  };

  const extensionTheme = Effect.fn("Theme.cursorExtension")(function* (applied: Applied) {
    const descriptor = applied.theme.files["vscode.json"];
    if (!descriptor) return null;
    const text = yield* lifted.readFile(descriptor);
    const json: unknown = yield* Effect.try({
      try: () => JSON.parse(text),
      catch: (cause) => new ThemeError({ message: cause instanceof Error ? cause.message : String(cause) }),
    });
    const name = field(json, "name");
    if (typeof name !== "string" || !/^[^\p{Cc}"\\]+$/u.test(name)) {
      return yield* new ThemeError({ message: "vscode.json has no usable theme name" });
    }
    const id = field(json, "extension");
    if (typeof id !== "string" || !/^[a-zA-Z0-9._-]+$/.test(id) || isInstalled(id)) return name;
    if (failedInstalls.has(id)) return null;
    return yield* run(env, "cursor", ["--install-extension", id]).pipe(
      Effect.as(name),
      Effect.catch((error) =>
        Effect.sync(() => {
          failedInstalls.add(id);
          applied.notes.push(`  note   Cursor: ${id} failed to install, using the generated Omarchy theme. ${error.message}`);
          return null;
        }),
      ),
    );
  });

  const installGenerated = Effect.fn("Theme.cursorGenerated")(function* (themePath: string) {
    const data = yield* lifted.readFile(themePath);
    const type = Option.getOrUndefined(parseObject(data))?.type;
    const version = `1.0.${fnv1a(encoder.encode(data))}`;
    const directory = `${extensions}/${generatedName}`;
    const manifest = {
      name: generatedName,
      displayName: "Omarchy",
      description: "Omarchy color theme",
      publisher: "local",
      version,
      engines: { vscode: "^1.70.0" },
      categories: ["Themes"],
      contributes: {
        themes: [{ label: "Omarchy", uiTheme: type === "light" ? "vs" : "vs-dark", path: "./themes/omarchy-color-theme.json", _watch: true }],
      },
    };
    yield* lifted.mkdir(`${directory}/themes`);
    yield* lifted.writeFile(`${directory}/themes/omarchy-color-theme.json`, data);
    yield* lifted.writeFile(`${directory}/package.json`, prettyJSON(manifest));

    const obsoleteFile = `${extensions}/.obsolete`;
    const gone = obsolete();
    const key = `${generatedID}-${version}`;
    if (key in gone) {
      delete gone[key];
      yield* backUp(env.paths, obsoleteFile);
      yield* Object.keys(gone).length === 0
        ? lifted.remove(obsoleteFile)
        : lifted.writeFile(obsoleteFile, JSON.stringify(gone).replace(/\//g, "\\/"));
    }

    const entry = {
      identifier: { id: generatedID },
      version,
      location: { $mid: 1, fsPath: directory, external: `file://${encodeURI(directory)}/`, path: directory, scheme: "file" },
      relativeLocation: generatedName,
    };
    const entries = [...registry().filter((each) => field(each.identifier, "id") !== generatedID), entry];
    const registryFile = `${extensions}/extensions.json`;
    yield* backUp(env.paths, registryFile);
    yield* lifted.writeFile(registryFile, JSON.stringify(entries));
  });

  return {
    name: "Cursor",
    installed: onPath(env, "cursor"),
    apply: Effect.fn("Theme.cursor")(function* (applied: Applied) {
      const extension = yield* extensionTheme(applied);
      if (extension === null) yield* installGenerated(currentFile(env.paths, "vscode-theme.json"));
      const colorTheme = extension ?? "Omarchy";
      const preferred = applied.theme.mode === "dark" ? "workbench.preferredDarkColorTheme" : "workbench.preferredLightColorTheme";
      const text = yield* lifted.readFile(settings);
      const updated = [preferred, "workbench.colorTheme"].reduce((each, key) => setJSONString(key, colorTheme, each), text);
      if (updated !== text) yield* writeWithBackup(env.paths, updated, settings);
    }),
  };
}

export function makeTargets(env: Env, scope: Scope.Scope, failedInstalls: Set<string>): readonly Target[] {
  const { home, paths } = env;
  return [
    {
      name: "macOS appearance",
      installed: Effect.succeed(true),
      apply: Effect.fn("Theme.macOSAppearance")(function* ({ theme }: Applied) {
        const source = `tell application "System Events" to tell appearance preferences to set dark mode to ${theme.mode === "dark"}`;
        const result = yield* lifted.exec(["/usr/bin/osascript", "-e", source]);
        if (result.status === 0) return;
        if (/\(-1743\)/.test(result.stderr)) {
          return yield* new ThemeError({ message: "Allow Gary to control System Events in System Settings › Privacy & Security › Automation" });
        }
        return yield* new ThemeError({
          message: result.stderr.trim().replace(/^\d+:\d+: execution error: /, "").replace(/ \(-?\d+\)$/, "") || "AppleScript failed",
        });
      }),
    },
    {
      name: "Wallpaper",
      installed: Effect.succeed(true),
      apply: Effect.fn("Theme.wallpaper")(function* ({ theme, background }: Applied) {
        if (!background) return yield* new ThemeError({ message: `${theme.name} has no backgrounds` });
        yield* lifted.wallpaper.set(background);
      }),
    },
    {
      name: "dinky",
      installed: Effect.sync(() => exists(`${home}/.config/dinky/dinky.toml`)),
      apply: Effect.fn("Theme.dinky")(function* ({ theme }: Applied) {
        const config = `${home}/.config/dinky/dinky.toml`;
        const strip = (color?: string) => (color ?? "").replace(/^#+/, "");
        const colors: Record<string, string> = {
          "active-color": `#${strip(theme.palette.accent)}ff`,
          "inactive-color": `#${strip(theme.palette.muted)}aa`,
        };
        const text = yield* lifted.readFile(config);
        let section = "";
        const replaced = new Set<string>();
        const lines = text.split("\n").map((line) => {
          const trimmed = line.replace(/^[ \t]+|[ \t]+$/g, "");
          if (trimmed.startsWith("[")) {
            section = trimmed.replace(/^[[\]]+|[[\]]+$/g, "");
            return line;
          }
          const key = section === "borders" ? Object.keys(colors).find((each) => new RegExp(`^${each}\\s*=`).test(trimmed)) : undefined;
          if (!key) return line;
          replaced.add(key);
          return line.match(/^[ \t]*/)![0] + `${key} = '${colors[key]}'`;
        });
        if (replaced.size !== Object.keys(colors).length) {
          return yield* new ThemeError({ message: "dinky.toml [borders] lacks active-color or inactive-color" });
        }
        const updated = lines.join("\n");
        if (updated !== text) yield* writeWithBackup(paths, updated, config);
      }),
    },
    {
      name: "Rex",
      installed: onPath(env, "rex"),
      apply: Effect.fn("Theme.rex")(function* ({ theme }: Applied) {
        const backup = `${paths.backups}/com.superlogical.rex.plist`;
        if (!exists(backup)) {
          yield* lifted.mkdir(paths.backups);
          yield* run(env, "defaults", ["export", "com.superlogical.rex", backup]);
        }
        const file = `${paths.support}/rex/Omarchy ${theme.name}`;
        yield* lifted.mkdir(dirname(file));
        yield* lifted.remove(file);
        yield* lifted.writeFile(file, yield* lifted.readFile(currentFile(paths, "ghostty.conf")));
        yield* run(env, "rex", ["do", "client.theme.import", `path=${file}`]);
        yield* run(env, "rex", ["do", "client.setting.interface.appearance.scheme", `value=${theme.mode}`]);
      }),
    },
    cursorTarget(env, failedInstalls),
    {
      name: "pi",
      installed: Effect.sync(() => exists(`${home}/.pi/agent`)),
      apply: Effect.fn("Theme.pi")(function* () {
        const agent = `${home}/.pi/agent`;
        yield* copyCurrent(paths, "pi.json", `${agent}/themes/omarchy-system.json`);
        yield* setJSONSetting(paths, `${agent}/settings.json`, "theme", "omarchy-system");
      }),
    },
    {
      name: "Claude Code",
      installed: Effect.sync(() => exists(`${home}/.claude`)),
      apply: Effect.fn("Theme.claudeCode")(function* () {
        const config = `${home}/.claude`;
        yield* copyCurrent(paths, "claude.json", `${config}/themes/omarchy.json`);
        yield* setJSONSetting(paths, `${config}/settings.json`, "theme", "custom:omarchy");
      }),
    },
    {
      name: "OpenCode",
      installed: Effect.sync(() => exists(`${home}/.config/opencode`)),
      apply: Effect.fn("Theme.openCode")(function* () {
        const config = `${home}/.config/opencode`;
        yield* copyCurrent(paths, "opencode.json", `${config}/themes/omarchy.json`);
        const cli = `${config}/cli.json`;
        const text = read(cli);
        const parsed = text === null ? Option.some({}) : parseObject(text);
        if (Option.isNone(parsed)) return yield* new ThemeError({ message: `could not parse ${cli}` });
        const settings: Record<string, unknown> = { ...parsed.value };
        const current = settings.theme;
        const theme: Record<string, unknown> = isObject(current) ? { ...current } : {};
        if (theme.name !== "omarchy") {
          theme.name = "omarchy";
          settings.theme = theme;
          yield* writeWithBackup(paths, prettyJSON(settings) + "\n", cli);
        }
        yield* signal("USR2", "opencode", true);
      }),
    },
    {
      name: "Herdr",
      installed: Effect.sync(() => exists(`${home}/.config/herdr-app`)),
      apply: Effect.fn("Theme.herdr")(function* () {
        const app = `${home}/.config/herdr-app`;
        yield* copyCurrent(paths, "herdr-app.json", `${app}/themes/omarchy.json`);
        yield* setJSONSetting(paths, `${app}/settings.json`, "theme", "omarchy");
      }),
    },
    t3CodeTarget(env),
    superegoTarget(env),
    {
      name: "Ghostty",
      installed: Effect.sync(() => ["/Applications", `${home}/Applications`].some((folder) => exists(`${folder}/Ghostty.app`))),
      apply: Effect.fn("Theme.ghostty")(function* () {
        const directories = [`${home}/.config/ghostty`, `${home}/Library/Application Support/com.mitchellh.ghostty`];
        const config =
          directories.flatMap((directory) => [`${directory}/config.ghostty`, `${directory}/config`]).find(exists) ??
          `${home}/.config/ghostty/config`;
        const line = `theme = "${currentFile(paths, "ghostty.conf")}"`;
        const text = read(config) ?? "";
        const lines = text.split("\n");
        let replaced = false;
        lines.forEach((existing, index) => {
          if (/^\s*theme\s*=/.test(existing)) {
            lines[index] = line;
            replaced = true;
          }
        });
        if (!replaced) {
          if (lines[lines.length - 1] === "") lines.pop();
          lines.push(line, "");
        }
        const updated = lines.join("\n");
        if (updated !== text) yield* writeWithBackup(paths, updated, config);
        yield* signal("USR2", "ghostty");
      }),
    },
    {
      name: "Hunk",
      installed: onPath(env, "hunk"),
      apply: Effect.fn("Theme.hunk")(function* () {
        yield* signal("WINCH", "hunk");
        yield* Effect.asVoid(Effect.forkIn(Effect.delay(signal("WINCH", "hunk"), "1 second"), scope));
      }),
    },
    heliumTarget,
    {
      name: "Gary bar",
      installed: onPath(env, "gary"),
      apply: Effect.fn("Theme.garyBar")(function* ({ theme }: Applied) {
        yield* applyBarAlpha(env, themeBarAlpha(theme) ?? 1);
      }),
    },
  ];
}

export function applyTarget(target: Target, applied: Applied): Effect.Effect<TargetResult> {
  return Effect.gen(function* () {
    const installed = yield* Effect.orElseSucceed(target.installed, () => false);
    if (!installed) return { status: "skipped", target: target.name };
    return yield* Effect.match(target.apply(applied), {
      onSuccess: (): TargetResult => ({ status: "applied", target: target.name }),
      onFailure: (error): TargetResult => ({ message: error.message, status: "failed", target: target.name }),
    });
  });
}
