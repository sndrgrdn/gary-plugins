import { Effect, Queue, Schedule, Schema, Stream, host } from "gary:effect";
import type { Display, Workspace } from "./topic";

type Switch = { monitor: number; workspace: number };
type Request = "displays" | "workspaces";

class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", { message: Schema.String }) {}

const DebugState = Schema.fromJsonString(Schema.Struct({ displays: Schema.Array(Schema.Struct({ uuid: Schema.String })) }));
const StreamEvent = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

const requests = Effect.runSync(Queue.unbounded<Request>());
let uuids: readonly string[] = [];
let monitors = new Map<number, Workspace[]>();
let app: string | null = null;
let mode = "main";
let pending: Switch | null = null;
let connected = false;

const wm = Effect.fn("Wm.exec")(function* (...argv: string[]) {
  const result = yield* host.exec(["gary-wm", ...argv]);
  if (result.status !== 0) return yield* new CommandFailed({ message: result.stderr.trim() });
  return result.stdout;
});

function request(kind: Request) {
  Queue.offerUnsafe(requests, kind);
}

const publish = Effect.suspend(() => {
  const displays = uuids.map((uuid, index): Display => {
    const workspaces = monitors.get(index + 1) ?? [];
    if (pending?.monitor !== index + 1) return { uuid, workspaces };
    const target = pending.workspace;
    return { uuid, workspaces: workspaces.map((each) => ({ ...each, focused: each.number === target })) };
  });
  return host.publish({ displays, app, mode });
});

const readDisplays = Effect.fn("Wm.readDisplays")(function* () {
  const state = yield* Schema.decodeUnknownEffect(DebugState)(yield* wm("debug-state"));
  if (state.displays.length === 0) return yield* new CommandFailed({ message: "gary-wm reported no displays" });
  uuids = state.displays.map((display) => display.uuid);
}, Effect.retry({ schedule: Schedule.spaced("1 second"), times: 5 }), Effect.catch((error) => host.log("debug-state failed: " + error.message)));

const refresh = Effect.fn("Wm.refresh")(function* () {
  const [workspaces, empty, focused] = yield* Effect.all(
    [
      wm("list-workspaces", "--all", "--format", "%{workspace} %{workspace-is-focused} %{monitor-id} %{workspace-layout}"),
      wm("list-workspaces", "--all", "--empty"),
      wm("list-windows", "--focused", "--workspace", "focused", "--format", "%{app-name}").pipe(
        Effect.catchTag("CommandFailed", () => Effect.succeed("")),
      ),
    ],
    { concurrency: "unbounded" },
  );
  const emptySet = new Set(empty.split("\n").filter(Boolean).map(Number));
  monitors = new Map();
  for (const line of workspaces.split("\n")) {
    const [number, isFocused, monitor, layout = ""] = line.split(" ");
    if (!number) continue;
    const list = monitors.get(Number(monitor)) ?? [];
    list.push({ number: Number(number), focused: isFocused === "true", empty: emptySet.has(Number(number)), layout });
    monitors.set(Number(monitor), list);
  }
  app = focused.trim() || null;
  yield* publish;
}, Effect.catch((error) => host.log("list-workspaces failed: " + error.message)));

const worker = Stream.fromQueue(requests).pipe(
  Stream.switchMap((kind) =>
    Stream.fromEffect(
      kind === "displays" || uuids.length === 0
        ? Effect.andThen(Effect.uninterruptible(readDisplays()), refresh())
        : refresh(),
    ),
  ),
  Stream.runDrain,
);

const clearState = Effect.suspend(() => {
  uuids = [];
  monitors = new Map();
  app = null;
  mode = "main";
  pending = null;
  return publish.pipe(Effect.catch(() => Effect.void));
});

const subscribeOnce = Effect.suspend(() => {
  let synced = false;
  return host.spawn(["gary-wm", "subscribe", "--all"]).pipe(
    Stream.runForEach((line) =>
      Effect.gen(function* () {
        const parsed = yield* Schema.decodeUnknownEffect(StreamEvent)(line).pipe(Effect.option);
        if (parsed._tag === "None") return;
        const ev = parsed.value;
        if (!synced) {
          synced = true;
          connected = true;
          request("displays");
        }
        const name = ev._event;
        if (name === "mode-changed") {
          mode = ev.mode || "main";
          yield* publish;
          return;
        }
        if (ev._initial === "true") return;
        switch (name) {
          case "startup":
          case "display-changed":
            pending = null;
            request("displays");
            break;
          case "workspace-changing": {
            const monitor = Number(ev.display);
            const workspace = Number(ev.workspace);
            if (Number.isFinite(monitor) && Number.isFinite(workspace)) {
              pending = { monitor, workspace };
              yield* publish;
            }
            break;
          }
          case "workspace-changed":
            pending = null;
            request("workspaces");
            break;
          case "focus-changed":
          case "focused-display-changed":
            request("workspaces");
            break;
        }
      }),
    ),
    Effect.catch((error) =>
      connected ? host.log("subscribe ended: " + error.message) : Effect.void,
    ),
    Effect.ensuring(
      Effect.suspend(() => {
        if (!connected) return Effect.void;
        connected = false;
        return clearState;
      }),
    ),
  );
});

const subscription = subscribeOnce.pipe(Effect.repeat(Schedule.spaced("2 seconds")));

export default {
  effect: Effect.all([worker, subscription], { concurrency: "unbounded" }).pipe(Effect.asVoid),

  methods: {
    refresh: () => request("displays"),
    state: () => ({ uuids: [...uuids], monitors: Object.fromEntries(monitors), app, mode, pending, connected }),
  },
} satisfies Gary.Service;
