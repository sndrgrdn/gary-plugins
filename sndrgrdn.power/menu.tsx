import { Effect, Option, Schedule, Schema, host } from "gary:effect";
import { batteryGlyph, batteryMode, hasBattery, type BatteryMode, type PresentBattery } from "./battery";

type Spacing = Gary.Theme["spacing"];
type Theme = Gary.Theme;

const width = 320;
const rowHeight = 32;
const headerHeight = 24;
const gigabyte = 1024 ** 3;

const Details = Schema.Struct({
  health: Schema.NullOr(Schema.Finite),
  cycles: Schema.NullOr(Schema.Finite),
  toFull: Schema.NullOr(Schema.Finite),
  toEmpty: Schema.NullOr(Schema.Finite),
  watts: Schema.NullOr(Schema.Finite),
});
type Details = typeof Details.Type;

const statusLabels: Record<BatteryMode, string> = {
  draining: "On battery",
  charging: "Charging",
  full: "Fully charged",
  holding: "On power, not charging",
};

let details: Details | null = null;

function field(report: string, key: string) {
  return new RegExp(`"${key}"\\s*=\\s*(-?\\d+)`).exec(report)?.[1] ?? null;
}

function parseDetails(report: string): Details {
  const readNumber = (key: string) => {
    const value = field(report, key);
    return value === null ? null : Number(value);
  };
  const readMinutes = (key: string) => {
    const value = readNumber(key);
    return value === null || value < 0 || value >= 65535 ? null : value;
  };
  const raw = readNumber("AppleRawMaxCapacity");
  const design = readNumber("DesignCapacity");
  const volts = readNumber("Voltage");
  const amperage = field(report, "InstantAmperage");
  const milliamps = amperage === null ? null : Number(BigInt.asIntN(64, BigInt(amperage)));
  return {
    health: raw !== null && raw > 0 && design !== null && design > 0 ? Math.min(100, Math.round((raw / design) * 100)) : null,
    cycles: readNumber("CycleCount"),
    toFull: readMinutes("AvgTimeToFull"),
    toEmpty: readMinutes("AvgTimeToEmpty"),
    watts: volts !== null && volts > 0 && milliamps !== null && milliamps !== 0 ? Math.abs((volts * milliamps) / 1e6) : null,
  };
}

const loadCachedDetails = Effect.gen(function* () {
  const stored = yield* host.storage.get("details");
  details = Option.getOrNull(Schema.decodeUnknownOption(Details)(stored));
}).pipe(Effect.catchTag("HostError", (error) => host.log(`failed to read cached details: ${error.message}`).pipe(Effect.ignore)));

const refresh = Effect.gen(function* () {
  const result = yield* host.exec(["/usr/sbin/ioreg", "-rn", "AppleSmartBattery"]);
  if (result.status !== 0) {
    const reason = result.stderr.trim();
    yield* host
      .log(reason ? `ioreg exited with status ${result.status}: ${reason}` : `ioreg exited with status ${result.status}`)
      .pipe(Effect.ignore);
    return;
  }
  details = parseDetails(result.stdout);
  yield* host.storage
    .set("details", details)
    .pipe(Effect.catchTag("HostError", (error) => host.log(`failed to cache details: ${error.message}`).pipe(Effect.ignore)));
}).pipe(Effect.catchTag("HostError", (error) => host.log(`ioreg failed: ${error.message}`).pipe(Effect.ignore)));

function formatDuration(minutes: number | null) {
  if (minutes === null) return "—";
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}

function Divider({ name, theme }: { name: string; theme: Theme }) {
  return (
    <row key={name} height={0}>
      <row key="line" height={1} width={width - 2 * theme.spacing.item} background="border" />
    </row>
  );
}

function Detail({ label, value, width }: { label: string; value: string; width: number }) {
  return (
    <row key={label} width={width} height={rowHeight}>
      <column key="text" gap={0}>
        <text key="label" fontSize={11} color="dim">{label}</text>
        <text key="value" color="foreground" height={18}>{value}</text>
      </column>
    </row>
  );
}

function Grid({ name, rows, spacing }: { name: string; rows: [string, string][]; spacing: Spacing }) {
  const cell = (width - 5 * spacing.item) / 2;
  return (
    <grid key={name} columns={2} gap={spacing.item} padding={[0, spacing.item]}>
      {rows.map(([label, value]) => <Detail label={label} value={value} width={cell} />)}
    </grid>
  );
}

function batteryRows(battery: PresentBattery): [string, string][] {
  const mode = batteryMode(battery);
  const remainingMinutes =
    mode === "charging" ? (details?.toFull ?? null) : mode === "draining" ? (details?.toEmpty ?? null) : null;
  return [
    ["Health", details?.health == null ? "—" : `${details.health}%`],
    ["Charge cycles", details?.cycles == null ? "—" : String(details.cycles)],
    [mode === "charging" ? "Time to full" : "Time left", formatDuration(remainingMinutes)],
    [mode === "charging" ? "Charging" : "Discharging", details?.watts ? `${details.watts.toFixed(1)} W` : "—"],
  ];
}

function systemRows(system: Gary.System | undefined): [string, string][] {
  if (!system) return [["CPU", "—"], ["Memory", "—"]];
  const { used, total, pressure } = system.memory;
  return [
    ["CPU", `${Math.round((1 - system.cpu.idle) * 100)}%`],
    ["Memory", `${(used / gigabyte).toFixed(1)} / ${Math.round(total / gigabyte)} GB`],
    ["Memory pressure", pressure[0].toUpperCase() + pressure.slice(1)],
  ];
}

export default {
  surface: { attach: true, anchors: { top: true, right: true }, margins: { top: 4, right: 4 } },

  effect: Effect.gen(function* () {
    yield* loadCachedDetails;
    yield* Effect.repeat(refresh, Schedule.spaced("5 seconds"));
  }),

  render(state) {
    const { theme } = state;
    const { spacing } = theme;
    const battery = state.battery;
    if (!hasBattery(battery)) {
      return <text color="dim" padding={spacing.section}>No battery</text>;
    }
    return (
      <column width={width} padding={[spacing.item, spacing.item, spacing.section, spacing.item]} gap={spacing.item}>
        <row key="hero" height={rowHeight + 2 * spacing.item} padding={[0, spacing.item]}>
          <text key="icon" font="icon" fontSize={22} width={28} align="center" y={0.5} color="foreground">{batteryGlyph(battery)}</text>
          <column key="labels" gap={0}>
            <text key="title" style="title">Battery</text>
            <text key="status" fontSize={11} color="dim">{statusLabels[batteryMode(battery)].toUpperCase()}</text>
          </column>
          <spacer />
          <text key="percent" style="title" fontSize={20}>{battery.percent}%</text>
        </row>
        <row key="level" height={4} padding={[0, spacing.item]}>
          <progress value={battery.percent / 100} width={width - 4 * spacing.item} height={4} color="foreground" />
        </row>
        <Grid name="battery" rows={batteryRows(battery)} spacing={spacing} />
        <Divider name="divider" theme={theme} />
        <text key="system" fontSize={11} font="strong" color="dim" height={headerHeight} padding={[0, spacing.item]}>SYSTEM</text>
        <Grid name="stats" rows={systemRows(state.system)} spacing={spacing} />
      </column>
    );
  },
} satisfies Gary.Menu;
