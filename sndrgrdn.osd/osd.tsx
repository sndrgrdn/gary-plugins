import { Effect, Fiber, Option, Stream, host, topic } from "gary:effect";

type Level = "volume" | "brightness";
type Reading = { value: number; muted: boolean; display: string | null };
type Step = { level: Level; direction: -1 | 0 | 1 };
type Target = { level: Level; reading: Reading };
type OsdState =
  | { readonly _tag: "Hidden" }
  | { readonly _tag: "Showing"; readonly target: Target; readonly hide: Fiber.Fiber<unknown, unknown> | null };

const steps = 16;
const hideDelay = "1.2 seconds";
const iconSize = 28;
const iconWidth = 36;
const valueWidth = 40;
const keys: Partial<Record<Gary.MediaKeyName, Step>> = {
  "volume-up": { level: "volume", direction: 1 },
  "volume-down": { level: "volume", direction: -1 },
  mute: { level: "volume", direction: 0 },
  "brightness-up": { level: "brightness", direction: 1 },
  "brightness-down": { level: "brightness", direction: -1 },
};

let osd: OsdState = { _tag: "Hidden" };

function currentTarget(level: Level): Reading | null {
  return osd._tag === "Showing" && osd.target.level === level ? osd.target.reading : null;
}

function read(state: Pick<Gary.State, "audio" | "brightness">, level: Level): Reading | null {
  if (level === "volume") {
    const output = state.audio?.output;
    if (output?.volume == null) return null;
    return { value: output.volume, muted: output.muted === true, display: null };
  }
  const displays = state.brightness?.displays ?? [];
  const display =
    displays.find((each) => each.builtin && each.brightness !== null)
    ?? displays.find((each) => each.brightness !== null);
  return display && display.brightness !== null
    ? { value: display.brightness, muted: false, display: display.id }
    : null;
}

function current(level: Level) {
  const readings = level === "volume"
    ? topic("audio").pipe(Stream.map((audio) => read({ audio }, level)))
    : topic("brightness").pipe(Stream.map((brightness) => read({ brightness }, level)));
  return Stream.runHead(readings).pipe(Effect.map(Option.getOrNull));
}

function glyph(level: Level, reading: Reading) {
  const percent = Math.round(reading.value * 100);
  if (level === "brightness") return "\u{F0379}";
  if (reading.muted || percent <= 0) return "\u{EEE8}";
  return percent <= 33 ? "\u{F026}" : percent <= 66 ? "\u{F027}" : "\u{F028}";
}

function stepped(from: Reading, direction: Step["direction"]): Reading {
  if (direction === 0) return { ...from, muted: !from.muted };
  const value = Math.min(steps, Math.max(0, Math.round(from.value * steps) + direction)) / steps;
  return { ...from, value, muted: false };
}

const apply = Effect.fn("Osd.apply")(function* (level: Level, from: Reading, to: Reading) {
  if (level === "brightness") {
    yield* host.brightness.set(to.value, to.display);
    return;
  }
  if (to.muted !== from.muted) yield* host.audio.setMuted(to.muted);
  if (to.value !== from.value) yield* host.audio.setVolume(to.value);
});

const press = Effect.fn("Osd.press")(function* (step: Step, state: Gary.State) {
  const known = currentTarget(step.level) ?? read(state, step.level);
  const from = known ?? (yield* current(step.level).pipe(
    Effect.map((now) => currentTarget(step.level) ?? now),
  ));
  if (!from) return;

  const to = stepped(from, step.direction);
  const previous = osd._tag === "Showing" ? osd.hide : null;
  const self = yield* Effect.fiber;
  osd = { _tag: "Showing", target: { level: step.level, reading: to }, hide: self };
  if (previous) yield* Fiber.interrupt(previous);

  yield* host.show("osd").pipe(
    Effect.onError(() =>
      Effect.sync(() => {
        if (osd._tag === "Showing" && osd.hide === self) osd = { _tag: "Hidden" };
      }),
    ),
  );
  yield* apply(step.level, from, to).pipe(
    Effect.catchTag("HostError", (error) => Effect.ignore(host.log(`media key failed: ${error.message}`))),
  );

  yield* Effect.sleep(hideDelay);
  if (osd._tag !== "Showing" || osd.hide !== self) return;
  yield* host.hide("osd").pipe(
    Effect.ensuring(
      Effect.sync(() => {
        if (osd._tag === "Showing" && osd.hide === self) osd = { _tag: "Hidden" };
      }),
    ),
  );
}, Effect.catchTag("HostError", (error) => Effect.ignore(host.log(`media key failed: ${error.message}`))));

export default {
  surfaces: {
    osd: { anchors: { bottom: true }, margins: { bottom: 68 }, clickThrough: true },
  },

  render(state) {
    const shown = osd._tag === "Showing" ? osd.target : { level: "volume" as const, reading: read(state, "volume") };
    const value = shown.reading?.value ?? 0;
    const { spacing } = state.theme;
    return (
      <row gap={spacing.section} padding={spacing.section}>
        <text key="icon" font="osd" fontSize={iconSize} width={iconWidth} height={iconSize} align="center" color="foreground">
          {shown.reading ? glyph(shown.level, shown.reading) : "\u{EEE8}"}
        </text>
        <progress key="level" value={value} width={144} height={spacing.item} radius={0} color="accent" background="alpha(foreground, 0.45)" animation="smooth" duration={0.14} />
        <text key="value" font="osd" width={valueWidth} align="trailing" color="foreground">{`${Math.round(value * 100)}%`}</text>
      </row>
    );
  },

  onMediaKey(event, state) {
    const step = keys[event.key];
    if (!step) return;
    return press(step, state);
  },
} satisfies Gary.Overlay;
