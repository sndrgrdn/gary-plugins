import { Effect, Option, Schema, Semaphore, Stream, host, topic } from "gary:effect";
import type { HostError } from "gary:effect";
import { glyph } from "./glyph";

type Spacing = Gary.Theme["spacing"];
type Theme = Gary.Theme;
type NamedWiFiNetwork = Omit<Gary.WiFiNetwork, "ssid"> & { readonly ssid: string };

type Interaction =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "PromptPassword"; readonly ssid: string }
  | { readonly _tag: "ConfirmForget"; readonly ssid: string }
  | { readonly _tag: "Connecting"; readonly ssid: string }
  | { readonly _tag: "Forgetting"; readonly ssid: string };

const width = 320;
const rowHeight = 32;
const headerHeight = 24;
const visibleRows = 8;
const checkWidth = 20;
const buttonSize = 28;
const grey = "mix(foreground, #000000, 0.35)";

const AddressSchema = Schema.Struct({
  device: Schema.String,
  ip: Schema.String,
  gateway: Schema.String,
});
type Address = typeof AddressSchema.Type;
const decodeAddress = Schema.decodeUnknownOption(AddressSchema);

const idle: Interaction = { _tag: "Idle" };
const networkGate = Semaphore.makeUnsafe(1);

let address: Address | null = null;
let interaction: Interaction = idle;
let problem: string | null = null;

function isBusy(current: Interaction): boolean {
  return current._tag === "Connecting" || current._tag === "Forgetting";
}

function selectNetworks(wifi: Gary.WiFi | undefined): NamedWiFiNetwork[] {
  const best = new Map<string, NamedWiFiNetwork>();
  for (const network of wifi?.networks ?? []) {
    if (!network.ssid) continue;
    const existing = best.get(network.ssid);
    if (!existing || existing.rssi < network.rssi) {
      best.set(network.ssid, { ...network, ssid: network.ssid });
    }
  }
  const current = wifi?.ssid;
  return [...best.values()].sort(
    (a, b) =>
      Number(b.ssid === current) - Number(a.ssid === current) ||
      Number(b.known) - Number(a.known) ||
      b.rssi - a.rssi,
  );
}

function wifiStatus(wifi: Gary.WiFi | undefined): string | null {
  if (!wifi?.available) return "No adapter";
  if (!wifi.power) return "Turned off";
  if (!wifi.connected) return "Not connected";
  return null;
}

function rowRadius({ radius, spacing }: Theme): number {
  return Math.max(0, radius.surface - spacing.item);
}

function run(effect: Effect.Effect<unknown, HostError>) {
  return Effect.sync(() => {
    problem = null;
  }).pipe(
    Effect.andThen(effect),
    Effect.catchTag("HostError", (error) =>
      Effect.sync(() => {
        problem = error.message;
      }),
    ),
    Effect.asVoid,
  );
}

const scan = run(host.wifi.scan());

const loadStoredAddress = Effect.gen(function* () {
  const stored = yield* host.storage.get("address");
  const decoded = decodeAddress(stored);
  if (Option.isSome(decoded)) address = decoded.value;
}).pipe(Effect.catchTag("HostError", () => Effect.void));

const lookupAddress = Effect.fn("Network.lookupAddress")(function* (device: string) {
  const [ip, gateway] = yield* Effect.all(
    [
      host.exec(["/usr/sbin/ipconfig", "getifaddr", device]),
      host.exec(["/usr/sbin/ipconfig", "getoption", device, "router"]),
    ],
    { concurrency: "unbounded" },
  );
  const next: Address = {
    device,
    ip: ip.status === 0 && ip.stdout.trim() ? ip.stdout.trim() : "--",
    gateway: gateway.status === 0 && gateway.stdout.trim() ? gateway.stdout.trim() : "--",
  };
  address = next;
  yield* host.storage.set("address", next).pipe(Effect.ignore);
}, Effect.catchTag("HostError", () =>
  Effect.sync(() => {
    address = null;
  }),
));

const trackAddress = Effect.gen(function* () {
  yield* loadStoredAddress;
  yield* topic("wifi").pipe(
    Stream.map((wifi) => (wifi.connected && wifi.interface ? wifi.interface : null)),
    Stream.changes,
    Stream.switchMap((device) =>
      Stream.fromEffect(
        Effect.suspend(() => {
          if (address?.device !== device) address = null;
          return device ? lookupAddress(device) : Effect.void;
        }),
      ),
    ),
    Stream.runDrain,
  );
});

function runNetworkMutation(next: Extract<Interaction, { _tag: "Connecting" | "Forgetting" }>, effect: Effect.Effect<unknown, HostError>) {
  return networkGate.withPermitsIfAvailable(1)(
    Effect.sync(() => {
      interaction = next;
    }).pipe(
      Effect.andThen(run(effect)),
      Effect.ensuring(
        Effect.sync(() => {
          interaction = idle;
        }),
      ),
    ),
  ).pipe(Effect.asVoid);
}

function joinNetwork(network: NamedWiFiNetwork, password: string | null) {
  if (network.secure && !network.known && password === null) {
    interaction = { _tag: "PromptPassword", ssid: network.ssid };
    return;
  }
  return runNetworkMutation({ _tag: "Connecting", ssid: network.ssid }, host.wifi.join(network.ssid, password));
}

function Divider({ name, theme }: { name: string; theme: Theme }) {
  return (
    <row key={name} height={0}>
      <row key="line" height={1} width={width - 2 * theme.spacing.item} background="border" />
    </row>
  );
}

function Switch({ on, action, tooltip }: { on: boolean; action: string; tooltip: string }) {
  return (
    <row
      key="switch"
      width={36}
      height={20}
      radius={10}
      padding={2}
      background={on ? "selected" : "control"}
      border={{ color: on ? "selected" : "alpha(foreground, 0.4)" }}
      action={action}
      tooltip={tooltip}
      animation="smooth"
    >
      <row key="knob" width={16} height={16} radius={8} background={on ? "foreground" : "dim"} x={on ? 16 : 0} />
    </row>
  );
}

function Header({ title, spacing }: { title: string; spacing: Spacing }) {
  return <text key={title} fontSize={11} font="strong" color="dim" height={headerHeight} padding={[0, spacing.item]}>{title.toUpperCase()}</text>;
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

function Details({ wifi, spacing }: { wifi: Gary.WiFi; spacing: Spacing }) {
  const cell = (width - 5 * spacing.item) / 2;
  const rows: [string, string][] = [
    ["Signal", wifi.rssi == null ? "--" : `${wifi.rssi} dBm`],
    ["Rate", wifi.transmitRate == null ? "--" : `${Math.round(wifi.transmitRate)} Mbps`],
    ["Channel", wifi.channel == null ? "--" : String(wifi.channel)],
    ["Noise", wifi.noise == null ? "--" : `${wifi.noise} dBm`],
    ["IP address", address?.ip ?? "--"],
    ["Gateway", address?.gateway ?? "--"],
  ];
  return (
    <grid key="details" columns={2} gap={spacing.item} padding={[0, spacing.item]}>
      {rows.map(([label, value]) => <Detail label={label} value={value} width={cell} />)}
    </grid>
  );
}

function NetworkRow({ network, current, theme }: { network: NamedWiFiNetwork; current: boolean; theme: Theme }) {
  const { spacing } = theme;
  const { ssid } = network;
  const pendingStatus =
    interaction._tag === "Connecting" && interaction.ssid === ssid
      ? "Connecting…"
      : interaction._tag === "Forgetting" && interaction.ssid === ssid
        ? "Forgetting…"
        : null;
  const pending = pendingStatus !== null;
  return (
    <row
      key={ssid}
      height={rowHeight}
      padding={[0, spacing.item]}
      radius={rowRadius(theme)}
      action={`join:${ssid}`}
      rightAction={network.known ? `options:${ssid}` : undefined}
      tooltip={network.known ? "Right-click to forget" : undefined}
      background={current ? "selected" : undefined}
      hovered={current ? undefined : { background: "hover" }}
      width={width - 2 * spacing.item}
    >
      <text
        key="icon"
        font="icon"
        fontSize={15}
        width={checkWidth}
        align="center"
        y={0.5}
        color="foreground"
        loop={pending ? { rotation: [0, 360] } : undefined}
      >
        {pending ? "\u{F04E6}" : "\u{F05A9}"}
      </text>
      <text key="name" color="foreground" font={current ? "strong" : undefined}>{ssid}</text>
      <spacer />
      {pendingStatus ? (
        <text key="status" color="dim">{pendingStatus}</text>
      ) : current ? (
        <text key="status" color="dim">Connected</text>
      ) : null}
      {network.secure ? <text key="lock" font="icon" fontSize={10} width={10} align="center" color="dim">{"\u{F033E}"}</text> : null}
    </row>
  );
}

function NetworkList({ state }: { state: Gary.State }) {
  const { spacing } = state.theme;
  if (state.wifi?.location !== "authorized") {
    return (
      <row key="location" height={rowHeight} padding={[0, spacing.item]} radius={rowRadius(state.theme)} action="location" hovered={{ background: "hover" }} width={width - 2 * spacing.item}>
        <text key="icon" font="icon" fontSize={15} width={checkWidth} align="center" y={0.5} color="dim">{"\u{F034E}"}</text>
        <text key="text">Allow Location to see network names</text>
      </row>
    );
  }
  if (!state.wifi?.networks && !problem) {
    return <text key="scanning" color="dim" height={rowHeight} padding={[0, spacing.item]}>Scanning Wi‑Fi…</text>;
  }
  const found = selectNetworks(state.wifi);
  const known = found.filter((network) => network.known);
  const other = found.filter((network) => !network.known);
  const rows = (network: NamedWiFiNetwork) => {
    const row = <NetworkRow network={network} current={network.ssid === state.wifi?.ssid} theme={state.theme} />;
    if (interaction._tag === "ConfirmForget" && interaction.ssid === network.ssid) {
      return [
        row,
        <row key="forget" height={rowHeight} padding={[0, spacing.item]} radius={rowRadius(state.theme)} action={`forget:${network.ssid}`} hovered={{ background: "hover" }} width={width - 2 * spacing.item}>
          <text key="icon" font="icon" fontSize={15} width={checkWidth} align="center" y={0.5} color="dim">{"\u{F0377}"}</text>
          <text key="text">Forget This Network</text>
        </row>,
      ];
    }
    if (interaction._tag === "PromptPassword" && interaction.ssid === network.ssid) {
      return [
        row,
        <input key="password" placeholder={`Password for ${network.ssid}`} submit="password" width={width - 2 * spacing.item} height={rowHeight} padding={[0, 2 * spacing.item + checkWidth]} />,
      ];
    }
    return [row];
  };
  return (
    <scroll key="networks" height={visibleRows * rowHeight} gap={0}>
      {known.length > 0 && <Header title="Known networks" spacing={spacing} />}
      {known.flatMap(rows)}
      {other.length > 0 && <Header title="Other networks" spacing={spacing} />}
      {other.flatMap(rows)}
    </scroll>
  );
}

export default {
  surface: { attach: true, anchors: { top: true, right: true }, margins: { top: 4, right: 4 } },

  effect: Effect.all([scan, trackAddress], { concurrency: "unbounded", discard: true }),

  render(state) {
    const { theme } = state;
    const { spacing } = theme;
    const wifi = state.wifi;
    const on = wifi?.power === true;
    const label = wifiStatus(wifi);
    return (
      <column width={width} padding={spacing.item} gap={spacing.item}>
        <row key="hero" height={rowHeight + 2 * spacing.item} padding={[0, spacing.item]}>
          <text key="icon" font="icon" fontSize={22} width={28} align="center" y={0.5} color="foreground" opacity={wifi?.connected ? 1 : 0.5}>{glyph(wifi)}</text>
          <column key="labels" gap={0}>
            <text key="title" style="title">{wifi?.connected && wifi.ssid ? wifi.ssid : "Wi‑Fi"}</text>
            {label ? <text key="status" fontSize={11} color="dim">{label.toUpperCase()}</text> : null}
          </column>
          <spacer />
          <row key="actions" gap={spacing.item}>
            {wifi?.connected ? (
              <text key="speedtest" action="speedtest" tooltip="Run a speed test" width={buttonSize} height={buttonSize} align="center" radius={theme.radius.control} fontSize={20} color={grey} background={`alpha(${grey}, 0.12)`} hovered={{ color: "accent", border: { color: "accent" } }}>
                {"\u{F04C5}"}
              </text>
            ) : null}
            {wifi?.available ? <Switch on={on} action="power" tooltip={on ? "Turn Wi‑Fi off" : "Turn Wi‑Fi on"} /> : null}
          </row>
        </row>
        {wifi?.connected ? <Details wifi={wifi} spacing={spacing} /> : null}
        <Divider name="divider" theme={theme} />
        {on ? <NetworkList state={state} /> : <text key="off" color="dim" height={rowHeight} padding={[0, spacing.item]}>Turn Wi‑Fi on to see networks</text>}
        {problem ? <text key="problem" style="bad" fontSize={11} padding={[0, spacing.item]}>{problem}</text> : null}
      </column>
    );
  },

  onAction(action, payload, state) {
    if (action === "speedtest") return run(host.show("speedtest").pipe(Effect.andThen(host.hide())));
    if (action === "power") {
      const nextPower = state.wifi?.power !== true;
      if (!nextPower && !isBusy(interaction)) interaction = idle;
      return run(
        host.wifi.setPower(nextPower).pipe(
          Effect.andThen(nextPower ? Effect.delay(host.wifi.scan(), "2 seconds") : Effect.void),
        ),
      );
    }
    if (action === "location") return run(host.wifi.requestLocation());
    if (action.startsWith("options:")) {
      if (isBusy(interaction)) return;
      const ssid = action.slice(8);
      interaction = interaction._tag === "ConfirmForget" && interaction.ssid === ssid ? idle : { _tag: "ConfirmForget", ssid };
      return;
    }
    if (action.startsWith("forget:")) {
      if (isBusy(interaction)) return;
      const ssid = action.slice(7);
      return runNetworkMutation({ _tag: "Forgetting", ssid }, host.wifi.forget(ssid));
    }
    const ssid = action.startsWith("join:")
      ? action.slice(5)
      : action === "password" && interaction._tag === "PromptPassword"
        ? interaction.ssid
        : null;
    if (!ssid || isBusy(interaction)) return;
    const network = selectNetworks(state.wifi).find((each) => each.ssid === ssid);
    if (!network || network.ssid === state.wifi?.ssid) return;
    return joinNetwork(network, action === "password" && typeof payload === "string" ? payload : null);
  },
} satisfies Gary.Menu;
