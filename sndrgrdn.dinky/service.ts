import { Effect, Queue, Schedule, Schema, Stream, host } from "gary:effect";
import type { Display, Workspace } from "./topic";

type Switch = { monitor: number; workspace: number };
type Request = "displays" | "workspaces";
type Lifecycle =
  | { readonly _tag: "Stopped" }
  | { readonly _tag: "Running"; readonly requests: Queue.Queue<void> };
type DisplaySync =
  | { readonly _tag: "Stale"; readonly uuids: readonly string[] }
  | { readonly _tag: "Fresh"; readonly uuids: readonly string[] };

class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", { message: Schema.String }) {}

const DebugState = Schema.fromJsonString(Schema.Struct({ displays: Schema.Array(Schema.Struct({ uuid: Schema.String })) }));

let lifecycle: Lifecycle = { _tag: "Stopped" };
let displays: DisplaySync = { _tag: "Stale", uuids: [] };
let monitors = new Map<number, Workspace[]>();
let app: string | null = null;
let pending: Switch | null = null;

function parseNumber(raw: string | undefined): number | null {
  if (!raw || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function parseMonitors(workspacesOutput: string, emptyOutput: string): Map<number, Workspace[]> {
  const emptySet = new Set<number>();
  for (const line of emptyOutput.split("\n")) {
    const number = parseNumber(line);
    if (number !== null) emptySet.add(number);
  }
  const result = new Map<number, Workspace[]>();
  for (const line of workspacesOutput.split("\n")) {
    if (!line) continue;
    const [numberRaw, focusedRaw, monitorRaw, layout = ""] = line.split(" ");
    const number = parseNumber(numberRaw);
    const monitor = parseNumber(monitorRaw);
    if (number === null || monitor === null) continue;
    const list = result.get(monitor) ?? [];
    list.push({ number, focused: focusedRaw === "true", empty: emptySet.has(number), layout });
    result.set(monitor, list);
  }
  return result;
}

function currentDisplays(): Display[] {
  return displays.uuids.map((uuid, index) => {
    const monitor = index + 1;
    const workspaces = monitors.get(monitor) ?? [];
    if (pending?.monitor !== monitor) return { uuid, workspaces };
    const target = pending.workspace;
    return { uuid, workspaces: workspaces.map((each) => ({ ...each, focused: each.number === target })) };
  });
}

const logFailure = (context: string) => (error: { readonly message: string }) =>
  Effect.ignore(host.log(`${context}: ${error.message}`));

const dinky = Effect.fn("Dinky.exec")(function* (...argv: string[]) {
  const result = yield* host.exec(["dinky", ...argv]);
  if (result.status !== 0) {
    return yield* new CommandFailed({ message: (result.stderr || result.stdout).trim() || `exit ${result.status}` });
  }
  return result.stdout;
});

const request = (kind: Request): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (kind === "displays") displays = { _tag: "Stale", uuids: displays.uuids };
    return lifecycle._tag === "Running" ? Effect.asVoid(Queue.offer(lifecycle.requests, undefined)) : Effect.void;
  });

const publish = Effect.suspend(() => host.publish({ displays: currentDisplays(), app }));

const readDisplays = Effect.fn("Dinky.readDisplays")(
  function* () {
    const output = yield* dinky("debug-state");
    const state = yield* Schema.decodeUnknownEffect(DebugState)(output);
    if (state.displays.length === 0) return yield* new CommandFailed({ message: "dinky reported no displays" });
    displays = { _tag: "Fresh", uuids: state.displays.map((display) => display.uuid) };
  },
  Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }),
  Effect.catch((error) => {
    displays = { _tag: "Fresh", uuids: displays.uuids };
    return logFailure("debug-state failed")(error);
  }),
);

const refresh = Effect.fn("Dinky.refresh")(
  function* () {
    const [workspaces, empty, focused] = yield* Effect.all(
      [
        dinky("list-workspaces", "--all", "--format", "%{workspace} %{workspace-is-focused} %{monitor-id} %{workspace-layout}"),
        dinky("list-workspaces", "--all", "--empty"),
        dinky("list-windows", "--focused", "--workspace", "focused", "--format", "%{app-name}").pipe(
          Effect.catchTag("CommandFailed", () => Effect.succeed("")),
        ),
      ],
      { concurrency: "unbounded" },
    );
    monitors = parseMonitors(workspaces, empty);
    app = focused.trim() || null;
    yield* publish;
  },
  Effect.catch(logFailure("list-workspaces failed")),
);

const sync = Effect.gen(function* () {
  if (displays._tag === "Stale") yield* readDisplays();
  yield* refresh();
});

export default {
  effect: Effect.gen(function* () {
    const queue = yield* Queue.sliding<void>(1);
    lifecycle = { _tag: "Running", requests: queue };
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        if (lifecycle._tag === "Running" && lifecycle.requests === queue) lifecycle = { _tag: "Stopped" };
        yield* Queue.shutdown(queue);
      }),
    );
    yield* Queue.offer(queue, undefined);
    yield* Stream.fromQueue(queue).pipe(
      Stream.switchMap(() => Stream.fromEffect(sync)),
      Stream.runDrain,
    );
  }),

  methods: {
    "startup": () => request("displays"),
    "workspace-changing": (display, workspace) => {
      const monitor = parseNumber(display);
      const target = parseNumber(workspace);
      if (monitor === null || target === null) return Effect.void;
      pending = { monitor, workspace: target };
      return publish;
    },
    "workspace-changed": () => {
      pending = null;
      return request("workspaces");
    },
    "focus-changed": () => request("workspaces"),
    "display-changed": () => request("displays"),
    "state": () => ({ uuids: [...displays.uuids], monitors: Object.fromEntries(monitors), app, pending }),
  },
} satisfies Gary.Service;
