import { Effect, Schema, host } from "gary:effect";
import type { HostError, Scope } from "gary:effect";
import type { Topic } from "./topic";

class MenuError extends Schema.TaggedError<MenuError>()("MenuError", { message: Schema.String }) {}

const ThemeReply = Schema.Struct({ error: Schema.optional(Schema.String) });

let status: Topic = { recording: false, awake: false };
let pluginScope: Scope.Scope | undefined;

function publish(next: Partial<Topic>) {
  return Effect.suspend(() => {
    status = { ...status, ...next };
    return host.publish(status);
  });
}

function forkInPlugin<A, E>(effect: Effect.Effect<A, E>) {
  return Effect.suspend(() => Effect.asVoid(pluginScope ? Effect.forkIn(effect, pluginScope) : Effect.forkDetach(effect)));
}

function desktopPath(name: string, extension: string, now: Date) {
  const two = (value: number) => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return `~/Desktop/${name} ${date} at ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}.${extension}`;
}

function preview(text: string) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

const open = Effect.fn("Menu.open")(function* (target: string) {
  const result = yield* host.exec(["/usr/bin/open", target]);
  if (result.status !== 0) {
    return yield* new MenuError({ message: (result.stderr || result.stdout).trim() || `open exited with status ${result.status}` });
  }
});

function toast(card: Gary.Toast, onClick: Effect.Effect<void, HostError | MenuError> = Effect.void) {
  return forkInPlugin(
    host.toast(card).pipe(
      Effect.flatMap((outcome) => (outcome === "clicked" ? onClick : Effect.void)),
      Effect.catch((error) => host.log(`toast failed: ${error.message}`)),
      Effect.ignore,
    ),
  );
}

const clear = host.hide().pipe(Effect.andThen(Effect.sleep("250 millis")));

const select = clear.pipe(Effect.andThen(host.screen.select()));

const mainDisplay: Gary.ScreenArea = { display: null };

const screenshot = Effect.fn("Menu.screenshot")(function* (area: Gary.ScreenArea | null) {
  if (!area) return;
  const now = yield* Effect.sync(() => new Date());
  const path = yield* host.screen.capture(area, { path: desktopPath("Screenshot", "png", now), clipboard: true });
  yield* toast({ title: "Screenshot copied", body: "Saved to the Desktop", glyph: "\u{F0E51}", font: "icon" }, open(path));
});

const record = Effect.fn("Menu.record")(function* (area: Gary.ScreenArea | null, audio: boolean) {
  if (!area) return;
  const now = yield* Effect.sync(() => new Date());
  yield* host.screen.record(area, desktopPath("Screen Recording", "mov", now), { audio });
  yield* publish({ recording: true });
  yield* toast({ title: "Recording", body: "Stop it from the menu", glyph: "\u{F0EC3}", font: "icon" });
});

const stopRecording = Effect.gen(function* () {
  const path = yield* host.screen.stopRecording();
  yield* publish({ recording: false });
  if (path) yield* toast({ title: "Recording saved", body: "Saved to the Desktop", glyph: "\u{F0231}", font: "icon" }, open(path));
});

const pickColor = Effect.gen(function* () {
  yield* clear;
  const color = yield* host.colorpicker.pick();
  if (!color) return;
  yield* host.clipboard.writeText(color);
  yield* toast({ title: "Color copied", body: color, glyph: "\u{F020A}", font: "icon" });
});

const readText = Effect.gen(function* () {
  const area = yield* select;
  if (!area) return;
  const text = (yield* host.vision.readText(area)).trim();
  if (!text) return yield* toast({ title: "No text found", glyph: "\u{F113D}", font: "icon" });
  yield* host.clipboard.writeText(text);
  yield* toast({ title: "Text copied", body: preview(text), glyph: "\u{F113D}", font: "icon" });
});

const readCode = Effect.gen(function* () {
  const area = yield* select;
  if (!area) return;
  const payloads = (yield* host.vision.readCodes(area)).flatMap((code) => (code.symbology === "qr" && code.payload ? [code.payload] : []));
  if (!payloads.length) return yield* toast({ title: "No QR code found", glyph: "\u{F0433}", font: "icon" });
  yield* host.clipboard.writeText(payloads.join("\n"), true);
  yield* toast({ title: "QR code copied", glyph: "\u{F0433}", font: "icon" });
});

const theme = Effect.fn("Menu.theme")(function* (method: string, ...args: string[]) {
  const reply = yield* host.call({ plugin: "sndrgrdn.theme" }, method, ...args);
  const parsed = yield* Schema.decodeUnknownEffect(ThemeReply)(reply ?? {}).pipe(
    Effect.mapError(() => new MenuError({ message: `Theme replied ${JSON.stringify(reply)}` })),
  );
  if (parsed.error) return yield* new MenuError({ message: parsed.error });
});

const toggleAwake = Effect.gen(function* () {
  const awake = !status.awake;
  yield* host.power.stayAwake(awake ? "display" : "off");
  yield* publish({ awake });
  yield* toast(awake
    ? { title: "Staying awake", body: "The Mac and its display won't sleep", glyph: "\u{F0176}", font: "icon" }
    : { title: "Sleep allowed", glyph: "\u{F06CA}", font: "icon" });
});

const commands = {
  "screenshot-region": select.pipe(Effect.flatMap(screenshot)),
  "screenshot-display": clear.pipe(Effect.andThen(screenshot(mainDisplay))),
  "record-region": select.pipe(Effect.flatMap((area) => record(area, false))),
  "record-display": clear.pipe(Effect.andThen(record(mainDisplay, false))),
  "record-display-audio": clear.pipe(Effect.andThen(record(mainDisplay, true))),
  "record-stop": stopRecording,
  color: pickColor,
  text: readText,
  qr: readCode,
  theme: Effect.andThen(host.hide(), theme("picker")),
  "background-next": theme("background", "next"),
  "background-previous": theme("background", "previous"),
  awake: toggleAwake,
  lock: clear.pipe(Effect.andThen(host.power.lock())),
  sleep: clear.pipe(Effect.andThen(host.power.sleep())),
  "log-out": clear.pipe(Effect.andThen(host.power.logOut())),
  restart: clear.pipe(Effect.andThen(host.power.restart())),
  "shut-down": clear.pipe(Effect.andThen(host.power.shutDown())),
} satisfies Record<string, Effect.Effect<unknown, HostError | MenuError>>;

export type Command = keyof typeof commands;

function isCommand(name: string): name is Command {
  return Object.hasOwn(commands, name);
}

function perform(name: Command) {
  const command: Effect.Effect<unknown, HostError | MenuError> = commands[name];
  return command.pipe(
    Effect.catch((error) => Effect.andThen(
      host.log(`${name} failed: ${error.message}`),
      toast({ title: "Menu action failed", body: error.message, glyph: "\u{F002A}", font: "icon" }),
    )),
    Effect.ignore,
  );
}

const start = Effect.gen(function* () {
  pluginScope = yield* Effect.scope;
  yield* publish({});
}).pipe(Effect.catchTag("HostError", (error) => host.log(`startup publish failed: ${error.message}`)));

export default {
  effect: start,

  onHotkey(id) {
    if (id === "open") {
      return host.toggle().pipe(Effect.catchTag("HostError", (error) => host.log(`toggle failed: ${error.message}`)));
    }
  },

  methods: {
    run(name = "") {
      if (!isCommand(name)) return Effect.fail(new MenuError({ message: `usage: run <${Object.keys(commands).join(" | ")}>` }));
      return forkInPlugin(perform(name)).pipe(Effect.as(name));
    },
    state: () => Effect.sync(() => status),
  },
} satisfies Gary.Service;
