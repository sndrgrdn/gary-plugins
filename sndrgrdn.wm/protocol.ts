import { Schema } from "gary:effect";
import type { Display, FocusedWindow, ModeBindings, Settings, ThemeInfo, Workspace } from "./topic";

export type WorkspaceSwitch = { monitor: number; workspace: number };

export class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", {
  message: Schema.String,
}) {}

const DebugStateSchema = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.optional(Schema.Boolean),
    displays: Schema.Array(Schema.Struct({ uuid: Schema.String })),
  }),
);

const StreamEventSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

const BindingsResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    mode: Schema.String,
    enabled: Schema.Boolean,
    "config-path": Schema.String,
    "config-error": Schema.NullOr(Schema.String),
    warnings: Schema.Array(Schema.String),
    settings: Schema.Struct({
      workspaces: Schema.Number,
      "default-layout": Schema.String,
      "default-tiling": Schema.Boolean,
      borders: Schema.Boolean,
      animations: Schema.Boolean,
      "drag-placeholders": Schema.Boolean,
      "status-item": Schema.Boolean,
      "float-windows-without-fullscreen": Schema.Boolean,
      "follow-app-activation": Schema.Boolean,
    }),
    modes: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        active: Schema.Boolean,
        bindings: Schema.Array(
          Schema.Struct({
            combo: Schema.String,
            modifiers: Schema.Array(Schema.String),
            key: Schema.String,
            commands: Schema.Array(Schema.String),
          }),
        ),
      }),
    ),
  }),
);

const ThemeListSchema = Schema.fromJsonString(Schema.Array(Schema.String));

const ThemeQuerySchema = Schema.fromJsonString(
  Schema.Struct({
    theme: Schema.NullOr(Schema.String),
    selection: Schema.String,
    appearance: Schema.String,
  }),
);

export type BindingsPayload = typeof BindingsResponseSchema.Type;
export type ThemeQueryPayload = typeof ThemeQuerySchema.Type;

export const decodeDebugState = Schema.decodeUnknownEffect(DebugStateSchema);
export const decodeStreamEvent = Schema.decodeUnknownOption(StreamEventSchema);
export const decodeBindingsResponse = Schema.decodeUnknownEffect(BindingsResponseSchema);
export const decodeThemeList = Schema.decodeUnknownEffect(ThemeListSchema);
export const decodeThemeQuery = Schema.decodeUnknownEffect(ThemeQuerySchema);

export function formatExecError(result: Gary.ExecResult): string {
  return (result.stderr || result.stdout).trim() || `exit ${result.status}`;
}

export function parseFocusedWindow(raw: string): FocusedWindow | null {
  const line = raw.split("\n").find((row) => row.length > 0);
  if (!line) return null;
  const [idRaw, app = "", layout = "", floatingRaw = "", fullscreenRaw = ""] = line.split("\t");
  const id = Number(idRaw);
  if (!Number.isFinite(id) || id <= 0) return null;
  return {
    id,
    app,
    layout,
    floating: floatingRaw === "true",
    fullscreen: fullscreenRaw === "true",
  };
}

export function parseWorkspaces(
  workspacesRaw: string,
  emptyRaw: string,
  focusedWindow: FocusedWindow | null,
): Map<number, Workspace[]> {
  const emptySet = new Set(emptyRaw.split("\n").filter(Boolean).map(Number));
  const monitors = new Map<number, Workspace[]>();
  for (const line of workspacesRaw.split("\n")) {
    const [numberRaw, isFocused, monitorRaw, rawLayout = ""] = line.split(" ");
    if (!numberRaw) continue;
    const number = Number(numberRaw);
    const monitor = Number(monitorRaw);
    const focused = isFocused === "true";
    const layout = focused && focusedWindow?.layout.endsWith("_accordion") ? "accordion" : rawLayout;
    const list = monitors.get(monitor) ?? [];
    list.push({ number, focused, empty: emptySet.has(number), layout });
    monitors.set(monitor, list);
  }
  return monitors;
}

export function parseModeNames(raw: string, activeMode: string): ModeBindings[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((name) => ({ name, active: name === activeMode, bindings: [] }));
}

export function parseWorkspaceSwitch(event: Readonly<Record<string, string>>): WorkspaceSwitch | null {
  const monitor = Number(event.display);
  const workspace = Number(event.workspace);
  if (!Number.isFinite(monitor) || !Number.isFinite(workspace)) return null;
  return { monitor, workspace };
}

export function toBindingsInfo(info: BindingsPayload): {
  mode: string;
  enabled: boolean;
  configPath: string | null;
  configError: string | null;
  warnings: string[];
  settings: Settings;
  modes: ModeBindings[];
} {
  return {
    mode: info.mode || "main",
    enabled: info.enabled,
    configPath: info["config-path"] || null,
    configError: info["config-error"],
    warnings: [...info.warnings],
    settings: {
      workspaces: info.settings.workspaces,
      defaultLayout: info.settings["default-layout"],
      defaultTiling: info.settings["default-tiling"],
      borders: info.settings.borders,
      animations: info.settings.animations,
      dragPlaceholders: info.settings["drag-placeholders"],
      statusItem: info.settings["status-item"],
      floatWithoutFullscreen: info.settings["float-windows-without-fullscreen"],
      followAppActivation: info.settings["follow-app-activation"],
    },
    modes: info.modes.map((m) => ({
      name: m.name,
      active: m.active,
      bindings: m.bindings.map((b) => ({
        combo: b.combo,
        modifiers: [...b.modifiers],
        key: b.key,
        commands: [...b.commands],
      })),
    })),
  };
}

export function toThemeInfo(payload: ThemeQueryPayload): ThemeInfo {
  return {
    current: payload.theme,
    selection: payload.selection,
    appearance: payload.appearance,
  };
}

export function buildDisplays(
  uuids: readonly string[],
  monitors: ReadonlyMap<number, Workspace[]>,
  pending: WorkspaceSwitch | null,
): Display[] {
  return uuids.map((uuid, index): Display => {
    const workspaces = monitors.get(index + 1) ?? [];
    if (pending?.monitor !== index + 1) return { uuid, workspaces };
    const target = pending.workspace;
    return { uuid, workspaces: workspaces.map((each) => ({ ...each, focused: each.number === target })) };
  });
}

export function splitCommand(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  if (
    trimmed === "exec-and-forget" ||
    trimmed.startsWith("exec-and-forget ") ||
    trimmed.startsWith("exec-and-forget\t")
  ) {
    const rest = trimmed.slice("exec-and-forget".length).trimStart();
    return rest ? ["exec-and-forget", rest] : ["exec-and-forget"];
  }
  const out: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  let open = false;
  for (const ch of trimmed) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      open = true;
    } else if (/\s/.test(ch)) {
      if (open) {
        out.push(cur);
        cur = "";
        open = false;
      }
    } else {
      cur += ch;
      open = true;
    }
  }
  if (open) out.push(cur);
  return out;
}
