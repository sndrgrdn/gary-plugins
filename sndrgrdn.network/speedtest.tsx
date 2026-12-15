import { Effect, Semaphore, Stream, host } from "gary:effect";

type Direction = "download" | "upload";
type Phase =
  | { readonly _tag: "Running"; readonly direction: Direction }
  | { readonly _tag: "Done" }
  | { readonly _tag: "Failed" };
type Sweep =
  | { readonly _tag: "Sweeping"; readonly fraction: number }
  | { readonly _tag: "Live" };

const diameter = 208;
const center = diameter / 2;
const arcWidth = 4;
const arcRadius = center - arcWidth;
const dialStart = 135;
const dialSweep = 270;
const tickCount = 46;
const needleWidth = 4;
const needleTop = 20;
const needleLength = 64;
const dialGap = 48;
const captionHeight = 12;
const titleHeight = 16;
const buttonWidth = 80;
const buttonHeight = 24;
const scrim = "alpha(background, 0.78)";
const stops = [100, 250, 500, 1000, 2500, 5000, 10000] as const;

const directions: Record<Direction, { readonly label: string; readonly flag: string; readonly pattern: RegExp }> = {
  download: { label: "DOWNLOAD", flag: "-u", pattern: /Downlink(?: capacity)?: ([\d.]+) Mbps/ },
  upload: { label: "UPLOAD", flag: "-d", pattern: /Uplink(?: capacity)?: ([\d.]+) Mbps/ },
};

const runGate = Semaphore.makeUnsafe(1);

let speeds: Record<Direction, number> = { download: 0, upload: 0 };
let phase: Phase = { _tag: "Running", direction: "download" };
let fullScale: number = stops[0];
let sweep: Sweep = { _tag: "Sweeping", fraction: 0 };

function point(degrees: number, radius: number): string {
  const angle = (degrees * Math.PI) / 180;
  return `${(center + radius * Math.cos(angle)).toFixed(2)} ${(center + radius * Math.sin(angle)).toFixed(2)}`;
}

function ticks(major: boolean): string {
  const [outer, inner] = major ? [95, 87] : [93.5, 88.5];
  return Array.from({ length: tickCount }, (_, index) => index)
    .filter((index) => (index % 5 === 0) === major)
    .map((index) => {
      const degrees = dialStart + (index / (tickCount - 1)) * dialSweep;
      return `M ${point(degrees, outer)} L ${point(degrees, inner)}`;
    })
    .join(" ");
}

const scale = `M ${point(dialStart, arcRadius)} A ${arcRadius} ${arcRadius} 0 1 1 ${point(dialStart + dialSweep, arcRadius)}`;
const majorTicks = ticks(true);
const minorTicks = ticks(false);

function nextScale(current: number, value: number): number {
  const stop = stops.find((each) => value <= each * 0.92) ?? stops[stops.length - 1];
  return Math.max(current, stop);
}

function parseSpeed(direction: Direction, line: string): number | null {
  const match = directions[direction].pattern.exec(line);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function formatReading(value: number): string {
  return value.toFixed(value < 10 ? 1 : 0);
}

const measure = (direction: Direction) =>
  host.spawn(["script", "-q", "/dev/null", "networkQuality", directions[direction].flag, "-M", "10"]).pipe(
    Stream.runForEach((line) =>
      Effect.sync(() => {
        const value = parseSpeed(direction, line);
        if (value === null) return;
        speeds = { ...speeds, [direction]: value };
        fullScale = nextScale(fullScale, value);
      }),
    ),
    Effect.timeout("20 seconds"),
  );

const run = runGate.withPermitsIfAvailable(1)(
  Effect.gen(function* () {
    speeds = { download: 0, upload: 0 };
    fullScale = stops[0];
    phase = { _tag: "Running", direction: "download" };
    yield* measure("download");
    phase = { _tag: "Running", direction: "upload" };
    yield* measure("upload");
    phase = { _tag: "Done" };
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        phase = { _tag: "Failed" };
      }).pipe(Effect.andThen(Effect.ignore(host.log(`Speed test: ${error.message}`)))),
    ),
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        if (phase._tag === "Running") phase = { _tag: "Done" };
      }),
    ),
  ),
).pipe(Effect.asVoid);

const ignition = Effect.gen(function* () {
  yield* Effect.sleep("50 millis");
  sweep = { _tag: "Sweeping", fraction: 1 };
  yield* Effect.sleep("600 millis");
  sweep = { _tag: "Sweeping", fraction: 0 };
  yield* Effect.sleep("600 millis");
  sweep = { _tag: "Live" };
});

function Dial({ direction }: { direction: Direction }) {
  const value = speeds[direction];
  const fraction = sweep._tag === "Sweeping" ? sweep.fraction : Math.max(0, Math.min(1, value / fullScale));
  const lit = fraction > 0.004;
  const active = phase._tag === "Running" && phase.direction === direction;
  return (
    <stack key={direction} width={diameter} height={diameter} opacity={active || value > 0 ? 1 : 0.5} animation="smooth" duration={0.6}>
      <shape
        key="scale"
        width={diameter}
        height={diameter}
        paths={[
          { d: scale, stroke: "alpha(foreground, 0.14)", lineWidth: arcWidth, cap: "round" },
          { d: scale, stroke: lit ? "alpha(accent, 0.18)" : "alpha(accent, 0)", lineWidth: arcWidth * 3, cap: "round", trim: [0, fraction] },
          { d: scale, stroke: lit ? "accent" : "alpha(accent, 0)", lineWidth: arcWidth, cap: "round", trim: [0, fraction] },
          { d: minorTicks, stroke: "alpha(foreground, 0.12)", lineWidth: 1, cap: "round" },
          { d: majorTicks, stroke: "alpha(foreground, 0.3)", lineWidth: 2, cap: "round" },
        ]}
      />
      <stack key="needle" x={center - needleWidth / 2} width={needleWidth} height={diameter} rotation={dialStart + fraction * dialSweep - 270}>
        <row
          key="sliver"
          y={needleTop}
          width={needleWidth}
          height={needleLength}
          radius={needleWidth / 2}
          background={{ gradient: "linear", colors: ["accent", "accent", "alpha(accent, 0)"], angle: 90 }}
        />
      </stack>
      <column key="readout" y={center + 8} width={diameter} gap={0} animation="none">
        <text key="value" width={diameter} height={32} align="center" fontSize={24} font="strong" color="foreground">{formatReading(value)}</text>
        <text key="unit" width={diameter} height={captionHeight} align="center" fontSize={10} color="dim">Mbps</text>
      </column>
      <text key="label" y={diameter - captionHeight} width={diameter} height={captionHeight} align="center" fontSize={10} font="strong" color="dim">
        {directions[direction].label}
      </text>
    </stack>
  );
}

export default {
  surfaces: { speedtest: { focusable: true, background: "none" } },

  effect: Effect.all([ignition, run], { concurrency: "unbounded", discard: true }),

  render(state) {
    const { spacing } = state.theme;
    const screen = { width: state.display?.width ?? 1728, height: state.display?.height ?? 1117 };
    const wifi = state.wifi;
    const title = wifi?.connected ? (wifi.ssid ?? "Wi‑Fi") : "";
    const running = phase._tag === "Running";
    const failed = phase._tag === "Failed";
    const width = 2 * diameter + dialGap;
    const height = titleHeight + diameter + buttonHeight + 2 * spacing.section + (failed ? spacing.section + titleHeight : 0);
    return (
      <stack key="backdrop" width={screen.width} height={screen.height}>
        <row key="scrim" width={screen.width} height={screen.height} background={scrim} action="close" />
        <column key="cluster" x={(screen.width - width) / 2} y={Math.round((screen.height - height) / 2 / 4) * 4} width={width} height={height} gap={spacing.section} action="cluster">
          <text key="title" width={width} height={titleHeight} align="center" fontSize={10} font="strong" color="dim">{title.toUpperCase()}</text>
          <row key="dials" gap={dialGap}>
            <Dial direction="download" />
            <Dial direction="upload" />
          </row>
          <row key="again" width={width} height={buttonHeight}>
            <spacer key="leading" />
            <button
              key="button"
              style="button"
              hover="button-hover"
              width={buttonWidth}
              height={buttonHeight}
              action={running ? undefined : "again"}
              tooltip="Measure again"
              opacity={running ? 0 : 1}
              animation="smooth"
            >
              <text key="text" fontSize={11} color="foreground">Run Again</text>
            </button>
            <spacer key="trailing" />
          </row>
          {failed && <text key="error" width={width} height={titleHeight} align="center" fontSize={11} color="bad">Speed test failed</text>}
        </column>
      </stack>
    );
  },

  onKey(key) {
    if (key !== "enter") return false;
    return phase._tag === "Running" ? true : run;
  },

  onAction(action) {
    if (action === "close") {
      return host.hide("speedtest").pipe(Effect.catchTag("HostError", (error) => Effect.ignore(host.log(error.message))));
    }
    if (action === "again" && phase._tag !== "Running") return run;
  },
} satisfies Gary.Overlay;
