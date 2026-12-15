import { Effect, Option, Queue, Schedule, Schema, Stream, host } from "gary:effect";
import {
  CommandFailed,
  buildDisplays,
  decodeBindingsResponse,
  decodeDebugState,
  decodeStreamEvent,
  decodeThemeList,
  decodeThemeQuery,
  formatExecError,
  parseFocusedWindow,
  parseModeNames,
  parseWorkspaceSwitch,
  parseWorkspaces,
  splitCommand,
  toBindingsInfo,
  toThemeInfo,
  type WorkspaceSwitch,
} from "./protocol";
import type { FocusedWindow, ModeBindings, Settings, ThemeInfo, Topic, Workspace } from "./topic";

type RefreshRequest = "displays" | "workspaces";
type ActionJob = { disposition: "hide" | "stay"; kind: string; args: string[] };

type Runtime = {
  readonly requests: Queue.Queue<RefreshRequest>;
  readonly infoRequests: Queue.Queue<void>;
  readonly actions: Queue.Queue<ActionJob>;
};

type Lifecycle =
  | { readonly _tag: "Stopped" }
  | { readonly _tag: "Running"; readonly runtime: Runtime };

type Bindings =
  | {
      readonly _tag: "Loaded";
      readonly configPath: string | null;
      readonly configError: string | null;
      readonly warnings: string[];
      readonly settings: Settings | null;
      readonly modes: ModeBindings[];
    }
  | { readonly _tag: "Unsupported"; readonly modes: ModeBindings[] };

type ConnectedSession = {
  readonly _tag: "Connected";
  uuids: readonly string[];
  monitors: Map<number, Workspace[]>;
  app: string | null;
  mode: string;
  focusedWindow: FocusedWindow | null;
  enabled: boolean;
  bindings: Bindings;
  theme: ThemeInfo | null;
  themes: string[];
  lastError: string | null;
  pending: WorkspaceSwitch | null;
};

type Session =
  | { readonly _tag: "Disconnected"; readonly enabled: boolean; lastError: string | null }
  | ConnectedSession;

class ActionFailed extends Schema.TaggedError<ActionFailed>()("ActionFailed", {
  label: Schema.String,
  message: Schema.String,
}) {}

const infoTriggerCommands = new Set(["enable", "mode", "reload-config", "theme"]);

function createConnected(enabled: boolean, lastError: string | null): ConnectedSession {
  return {
    _tag: "Connected",
    uuids: [],
    monitors: new Map(),
    app: null,
    mode: "main",
    focusedWindow: null,
    enabled,
    bindings: { _tag: "Loaded", configPath: null, configError: null, warnings: [], settings: null, modes: [] },
    theme: null,
    themes: [],
    lastError,
    pending: null,
  };
}

let lifecycle: Lifecycle = { _tag: "Stopped" };
let session: Session = { _tag: "Disconnected", enabled: true, lastError: null };

const requireRuntime = Effect.suspend(() =>
  lifecycle._tag === "Running"
    ? Effect.succeed(lifecycle.runtime)
    : Effect.fail(new CommandFailed({ message: "Gary WM service is starting" })),
);

function toTopic(current: Session): Topic {
  if (current._tag === "Disconnected") {
    return {
      displays: [],
      app: null,
      mode: "main",
      focusedWindow: null,
      enabled: current.enabled,
      configPath: null,
      configError: null,
      warnings: [],
      settings: null,
      modes: [],
      theme: null,
      themes: [],
      bindingsSupported: true,
      lastError: current.lastError,
    };
  }
  const loaded = current.bindings._tag === "Loaded" ? current.bindings : null;
  return {
    displays: buildDisplays(current.uuids, current.monitors, current.pending),
    app: current.app,
    mode: current.mode,
    focusedWindow: current.focusedWindow,
    enabled: current.enabled,
    configPath: loaded?.configPath ?? null,
    configError: loaded?.configError ?? null,
    warnings: loaded?.warnings ?? [],
    settings: loaded?.settings ?? null,
    modes: current.bindings.modes,
    theme: current.theme,
    themes: current.themes,
    bindingsSupported: current.bindings._tag === "Loaded",
    lastError: current.lastError,
  };
}

function toStateSnapshot(current: Session): Gary.Json {
  const topic = toTopic(current);
  return {
    uuids: current._tag === "Connected" ? [...current.uuids] : [],
    monitors: current._tag === "Connected" ? Object.fromEntries(current.monitors) : {},
    app: topic.app,
    mode: topic.mode,
    focusedWindow: topic.focusedWindow,
    enabled: topic.enabled,
    configPath: topic.configPath,
    configError: topic.configError,
    warnings: topic.warnings,
    settings: topic.settings,
    modes: topic.modes,
    theme: topic.theme,
    themes: topic.themes,
    bindingsSupported: topic.bindingsSupported,
    lastError: topic.lastError,
    pending: current._tag === "Connected" ? current.pending : null,
    connected: current._tag === "Connected",
  };
}

const publish = Effect.suspend(() => host.publish(toTopic(session)));

const wm = Effect.fn("Wm.exec")(function* (...argv: string[]) {
  const result = yield* host.exec(["gary-wm", ...argv]);
  if (result.status !== 0) {
    return yield* new CommandFailed({ message: formatExecError(result) });
  }
  return result.stdout;
});

function request(rt: Runtime, kind: RefreshRequest) {
  return Queue.offer(rt.requests, kind).pipe(Effect.asVoid);
}

function requestInfo(rt: Runtime) {
  return Queue.offer(rt.infoRequests, undefined).pipe(Effect.asVoid);
}

const readDisplays = Effect.fn("Wm.readDisplays")(
  function* () {
    const debug = yield* decodeDebugState(yield* wm("debug-state"));
    if (debug.displays.length === 0) return yield* new CommandFailed({ message: "gary-wm reported no displays" });
    if (session._tag !== "Connected") return;
    session.uuids = debug.displays.map((display) => display.uuid);
    if (debug.enabled !== undefined) session.enabled = debug.enabled;
  },
  Effect.retry({ schedule: Schedule.spaced("1 second"), times: 5 }),
  Effect.catch((error) => host.log(`debug-state failed: ${error.message}`)),
);

const refresh = Effect.fn("Wm.refresh")(
  function* () {
    if (session._tag !== "Connected") return;
    const [workspacesRaw, emptyRaw, focusedRaw] = yield* Effect.all(
      [
        wm("list-workspaces", "--all", "--format", "%{workspace} %{workspace-is-focused} %{monitor-id} %{workspace-layout}"),
        wm("list-workspaces", "--all", "--empty"),
        wm(
          "list-windows",
          "--focused",
          "--workspace",
          "focused",
          "--format",
          "%{window-id}%{tab}%{app-name}%{tab}%{window-layout}%{tab}%{window-is-floating}%{tab}%{window-is-fullscreen}",
        ).pipe(Effect.catchTag("CommandFailed", () => Effect.succeed(""))),
      ],
      { concurrency: "unbounded" },
    );
    if (session._tag !== "Connected") return;
    session.focusedWindow = parseFocusedWindow(focusedRaw);
    session.app = session.focusedWindow?.app || null;
    session.monitors = parseWorkspaces(workspacesRaw, emptyRaw, session.focusedWindow);
    yield* publish;
  },
  Effect.catch((error) => host.log(`list-workspaces failed: ${error.message}`)),
);

const readInfo = Effect.fn("Wm.readInfo")(
  function* () {
    if (session._tag !== "Connected") return;
    const [bindingsResult, themesResult, themeResult] = yield* Effect.all(
      [
        wm("list-bindings", "--json").pipe(Effect.flatMap(decodeBindingsResponse), Effect.option),
        wm("list-themes", "--json").pipe(Effect.flatMap(decodeThemeList), Effect.option),
        wm("theme", "--json").pipe(Effect.flatMap(decodeThemeQuery), Effect.option),
      ],
      { concurrency: "unbounded" },
    );
    if (session._tag !== "Connected") return;

    if (Option.isSome(bindingsResult)) {
      const info = toBindingsInfo(bindingsResult.value);
      session.mode = info.mode;
      session.enabled = info.enabled;
      session.bindings = {
        _tag: "Loaded",
        configPath: info.configPath,
        configError: info.configError,
        warnings: info.warnings,
        settings: info.settings,
        modes: info.modes,
      };
    } else {
      const [modesRaw, debugRaw] = yield* Effect.all(
        [
          wm("list-modes").pipe(Effect.option),
          wm("debug-state").pipe(Effect.flatMap(decodeDebugState), Effect.option),
        ],
        { concurrency: "unbounded" },
      );
      if (session._tag !== "Connected") return;
      if (Option.isSome(debugRaw) && debugRaw.value.enabled !== undefined) {
        session.enabled = debugRaw.value.enabled;
      }
      session.bindings = {
        _tag: "Unsupported",
        modes: Option.isSome(modesRaw) ? parseModeNames(modesRaw.value, session.mode) : session.bindings.modes,
      };
    }

    if (Option.isSome(themesResult)) {
      session.themes = [...themesResult.value];
    }
    if (Option.isSome(themeResult)) {
      session.theme = toThemeInfo(themeResult.value);
    }
    yield* publish;
  },
  Effect.catch((error) => host.log(`readInfo failed: ${error.message}`)),
);

const execWmStep = Effect.fn("Wm.execWmStep")(function* (label: string, argv: string[], priorWindowId: number | null) {
  let result = yield* host.exec(["gary-wm", ...argv]);
  if (
    result.status !== 0 &&
    argv[0] === "layout" &&
    !argv.includes("--window-id") &&
    priorWindowId !== null &&
    /no window|focused/i.test(result.stderr)
  ) {
    result = yield* host.exec(["gary-wm", ...argv, "--window-id", String(priorWindowId)]);
  }
  if (result.status !== 0) {
    return yield* new ActionFailed({ label, message: formatExecError(result) });
  }
});

const execChecked = Effect.fn("Wm.execChecked")(function* (label: string, argv: string[]) {
  const result = yield* host.exec(argv);
  if (result.status !== 0) {
    return yield* new ActionFailed({ label, message: formatExecError(result) });
  }
});

const clearLastError = Effect.suspend(() => {
  if (session.lastError === null) return Effect.void;
  session.lastError = null;
  return publish;
});

const runAction = Effect.fn("Wm.runAction")(
  function* (rt: Runtime, job: ActionJob) {
    const priorWindowId = session._tag === "Connected" ? (session.focusedWindow?.id ?? null) : null;
    if (job.disposition === "hide") {
      yield* host.hide().pipe(Effect.ignore);
      yield* Effect.sleep("120 millis");
    }

    switch (job.kind) {
      case "wm": {
        if (job.args.length === 0) return;
        yield* execWmStep(`gary-wm ${job.args.join(" ")}`, job.args, priorWindowId);
        yield* clearLastError;
        yield* request(rt, "workspaces");
        if (infoTriggerCommands.has(job.args[0] ?? "")) {
          yield* requestInfo(rt);
        }
        return;
      }
      case "wm-batch": {
        const lines = (job.args[0] ?? "")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        for (const line of lines) {
          const argv = splitCommand(line);
          if (argv.length === 0) continue;
          yield* execWmStep(line, argv, priorWindowId);
        }
        yield* clearLastError;
        yield* request(rt, "workspaces");
        yield* requestInfo(rt);
        return;
      }
      case "open-config": {
        const configPath =
          session._tag === "Connected" && session.bindings._tag === "Loaded" ? session.bindings.configPath : null;
        const argv = configPath
          ? ["/usr/bin/open", configPath]
          : ["/bin/sh", "-c", 'open "$HOME/.config/gary/wm.toml"'];
        yield* execChecked("open-config", argv);
        return;
      }
      case "open-log": {
        yield* execChecked("open-log", ["/bin/sh", "-c", 'open "$HOME/Library/Logs/gary-wm.log"']);
        return;
      }
      case "quit": {
        yield* execChecked("quit", ["/usr/bin/osascript", "-e", 'tell application id "com.sndrgrdn.gary-wm" to quit']);
        return;
      }
    }
  },
  Effect.catch((error) =>
    Effect.gen(function* () {
      const label = error._tag === "ActionFailed" ? error.label : "action";
      session.lastError = error.message;
      yield* host.log(`${label} failed: ${error.message}`);
      yield* publish.pipe(Effect.ignore);
    }),
  ),
);

const subscribeOnce = (rt: Runtime) =>
  Effect.suspend(() =>
    host.spawn(["gary-wm", "subscribe", "--all"]).pipe(
      Stream.runForEach((line) =>
        Effect.gen(function* () {
          const parsed = decodeStreamEvent(line);
          if (Option.isNone(parsed)) return;
          const ev = parsed.value;
          if (session._tag === "Disconnected") {
            session = createConnected(session.enabled, session.lastError);
            yield* request(rt, "displays");
            yield* requestInfo(rt);
          }
          const name = ev._event;
          if (name === "mode-changed") {
            const nextMode = ev.mode || "main";
            session.mode = nextMode;
            session.bindings = {
              ...session.bindings,
              modes: session.bindings.modes.map((m) => ({ ...m, active: m.name === nextMode })),
            };
            yield* publish;
            if (ev._initial !== "true") yield* requestInfo(rt);
            return;
          }
          if (ev._initial === "true") return;
          switch (name) {
            case "startup":
            case "display-changed":
              session.pending = null;
              yield* request(rt, "displays");
              yield* requestInfo(rt);
              break;
            case "theme-changed":
              yield* requestInfo(rt);
              break;
            case "workspace-changing": {
              const next = parseWorkspaceSwitch(ev);
              if (next) {
                session.pending = next;
                yield* publish;
              }
              break;
            }
            case "workspace-changed":
              session.pending = null;
              yield* request(rt, "workspaces");
              break;
            case "focus-changed":
            case "focused-display-changed":
              yield* request(rt, "workspaces");
              break;
          }
        }),
      ),
      Effect.catch((error) => (session._tag === "Connected" ? host.log(`subscribe ended: ${error.message}`) : Effect.void)),
      Effect.ensuring(
        Effect.suspend(() => {
          if (session._tag !== "Connected") return Effect.void;
          session = { _tag: "Disconnected", enabled: false, lastError: null };
          return publish.pipe(Effect.ignore);
        }),
      ),
    ),
  );

const start = Effect.gen(function* () {
  const [requests, infoRequests, actions] = yield* Effect.all([
    Queue.unbounded<RefreshRequest>(),
    Queue.unbounded<void>(),
    Queue.unbounded<ActionJob>(),
  ]);
  const rt: Runtime = { requests, infoRequests, actions };
  lifecycle = { _tag: "Running", runtime: rt };

  const worker = Stream.fromQueue(rt.requests).pipe(
    Stream.switchMap((kind) =>
      Stream.fromEffect(
        kind === "displays" || (session._tag === "Connected" && session.uuids.length === 0)
          ? Effect.andThen(Effect.uninterruptible(readDisplays()), refresh())
          : refresh(),
      ),
    ),
    Stream.runDrain,
  );

  const infoWorker = Stream.fromQueue(rt.infoRequests).pipe(
    Stream.switchMap(() => Stream.fromEffect(readInfo())),
    Stream.runDrain,
  );

  const actionWorker = Stream.fromQueue(rt.actions).pipe(
    Stream.runForEach((job) => runAction(rt, job)),
  );

  const subscription = subscribeOnce(rt).pipe(Effect.repeat(Schedule.spaced("2 seconds")));

  yield* Effect.all([worker, infoWorker, actionWorker, subscription], { concurrency: "unbounded" });
}).pipe(
  Effect.ensuring(
    Effect.sync(() => {
      lifecycle = { _tag: "Stopped" };
    }),
  ),
);

export default {
  effect: start,

  methods: {
    refresh: () =>
      Effect.suspend(() =>
        lifecycle._tag === "Running"
          ? Effect.all([request(lifecycle.runtime, "displays"), requestInfo(lifecycle.runtime)], { discard: true })
          : Effect.void,
      ),
    refreshInfo: () => Effect.suspend(() => (lifecycle._tag === "Running" ? requestInfo(lifecycle.runtime) : Effect.void)),
    run: (disposition = "stay", kind = "wm", ...args: string[]) =>
      requireRuntime.pipe(
        Effect.flatMap((rt) =>
          Queue.offer(rt.actions, { disposition: disposition === "hide" ? "hide" : "stay", kind, args }),
        ),
        Effect.as(kind),
      ),
    state: () => toStateSnapshot(session),
  },
} satisfies Gary.Service;
