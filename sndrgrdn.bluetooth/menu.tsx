import { Effect, host } from "gary:effect";
import type { HostError } from "gary:effect";
import { glyph } from "./glyph";

type Spacing = Gary.Theme["spacing"];
type Theme = Gary.Theme;
type ListedDevice = Gary.BluetoothDevice | Gary.BluetoothNearbyDevice;
type PendingAction = "Connecting…" | "Disconnecting…" | "Pairing…";
type Activity =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Busy"; readonly address: string; readonly doing: PendingAction }
  | { readonly _tag: "Failed"; readonly message: string };

const width = 320;
const rowHeight = 32;
const headerHeight = 24;
const visibleRows = 8;
const pairPrefix = "pair:";
const devicePrefix = "device:";

let activity: Activity = { _tag: "Idle" };

function setFailed(error: HostError) {
  return Effect.sync(() => {
    activity = { _tag: "Failed", message: error.message };
  });
}

function run(effect: Effect.Effect<unknown, HostError>) {
  return Effect.sync(() => {
    if (activity._tag === "Failed") activity = { _tag: "Idle" };
  }).pipe(
    Effect.andThen(effect),
    Effect.catchTag("HostError", setFailed),
    Effect.asVoid,
  );
}

function runForDevice(address: string, doing: PendingAction, effect: Effect.Effect<unknown, HostError>) {
  return Effect.sync(() => {
    activity = { _tag: "Busy", address, doing };
  }).pipe(
    Effect.andThen(effect),
    Effect.andThen(
      Effect.sync(() => {
        if (activity._tag === "Busy" && activity.address === address) activity = { _tag: "Idle" };
      }),
    ),
    Effect.catchTag("HostError", setFailed),
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        if (activity._tag === "Busy" && activity.address === address) activity = { _tag: "Idle" };
      }),
    ),
    Effect.asVoid,
  );
}

const discover = Effect.acquireRelease(
  host.bluetooth.discover(true),
  () => host.bluetooth.discover(false).pipe(Effect.ignore),
).pipe(Effect.catchTag("HostError", setFailed), Effect.asVoid);

function compareDevices(a: ListedDevice, b: ListedDevice) {
  return (a.name ?? a.address).localeCompare(b.name ?? b.address);
}

function status(bluetooth: Gary.Bluetooth | undefined) {
  if (bluetooth?.permission === "notDetermined") return "Allow access";
  if (!bluetooth?.available) return "No adapter";
  if (!bluetooth.power) return "Turned off";
  return null;
}

function rowRadius({ radius, spacing }: Theme) {
  return Math.max(0, radius.surface - spacing.item);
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

function Device({ device, theme }: { device: ListedDevice; theme: Theme }) {
  const { spacing } = theme;
  const paired = "connected" in device;
  const connected = paired && device.connected;
  const activeBusy = activity._tag === "Busy" && activity.address === device.address ? activity : null;
  const pending = activeBusy !== null;
  const detail = activeBusy ? activeBusy.doing : connected && device.battery !== null ? `${device.battery}%` : "";
  return (
    <row
      key={device.address}
      height={rowHeight}
      padding={[0, spacing.item]}
      radius={rowRadius(theme)}
      width={width - 2 * spacing.item}
      action={`${paired ? devicePrefix : pairPrefix}${device.address}`}
      background={connected ? "selected" : undefined}
      hovered={connected ? undefined : { background: "hover" }}
      tooltip={paired ? (connected ? "Disconnect" : "Connect") : "Pair"}
    >
      <text
        key="icon"
        font="icon"
        fontSize={15}
        width={20}
        align="center"
        y={0.5}
        color="foreground"
        loop={pending ? { rotation: [0, 360] } : undefined}
      >
        {pending ? "\u{F04E6}" : "\u{F00AF}"}
      </text>
      <text key="name" color="foreground" font={connected ? "strong" : undefined}>{device.name ?? device.address}</text>
      <spacer />
      <text key="detail" color="dim">{detail}</text>
    </row>
  );
}

function devices(bluetooth: Gary.Bluetooth, theme: Theme) {
  const { spacing } = theme;
  const sorted = [...bluetooth.devices].sort(compareDevices);
  const connected = sorted.filter((device) => device.connected);
  const paired = sorted.filter((device) => !device.connected);
  const nearby = [...bluetooth.nearby].sort(compareDevices);
  return (
    <scroll key="devices" height={visibleRows * rowHeight} gap={0}>
      {connected.length > 0 && <Header title="Connected" spacing={spacing} />}
      {connected.map((device) => <Device device={device} theme={theme} />)}
      {paired.length > 0 && <Header title="Paired" spacing={spacing} />}
      {paired.map((device) => <Device device={device} theme={theme} />)}
      <Header title="Nearby" spacing={spacing} />
      {nearby.length > 0
        ? nearby.map((device) => <Device device={device} theme={theme} />)
        : <text key="searching" color="dim" height={rowHeight} padding={[0, spacing.item]}>Looking for devices…</text>}
    </scroll>
  );
}

export default {
  surface: { attach: true, anchors: { top: true, right: true }, margins: { top: 4, right: 4 } },

  effect: discover,

  render(state) {
    const { theme } = state;
    const { spacing } = theme;
    const bluetooth = state.bluetooth;
    const on = bluetooth?.power === true;
    const label = status(bluetooth);
    return (
      <column width={width} padding={spacing.item} gap={spacing.item}>
        <row key="hero" height={rowHeight + 2 * spacing.item} padding={[0, spacing.item]}>
          <text key="icon" font="icon" fontSize={22} width={28} align="center" y={0.5} color="foreground" opacity={on ? 1 : 0.5}>{glyph(bluetooth)}</text>
          <column key="labels" gap={0}>
            <text key="title" style="title">Bluetooth</text>
            {label ? <text key="status" fontSize={11} color="dim">{label.toUpperCase()}</text> : null}
          </column>
          <spacer />
          {bluetooth?.available || bluetooth?.permission === "notDetermined" ? <Switch on={on} action="power" tooltip={on ? "Turn Bluetooth off" : "Turn Bluetooth on"} /> : null}
        </row>
        <Divider name="divider" theme={theme} />
        {bluetooth && on
          ? devices(bluetooth, theme)
          : <text key="off" color="dim" height={rowHeight} padding={[0, spacing.item]}>{bluetooth?.available ? "Turn Bluetooth on to see your devices" : "No Bluetooth adapter"}</text>}
        {activity._tag === "Failed" ? <text key="problem" style="bad" fontSize={11} padding={[0, spacing.item]}>{activity.message}</text> : null}
      </column>
    );
  },

  onAction(action, _payload, state) {
    const bluetooth = state.bluetooth;
    if (!bluetooth) return;
    if (action === "power") {
      return run(
        bluetooth.permission === "notDetermined"
          ? host.bluetooth.requestAccess()
          : host.bluetooth.setPower(bluetooth.power !== true),
      );
    }
    if (activity._tag === "Busy") return;
    if (action.startsWith(pairPrefix)) {
      const address = action.slice(pairPrefix.length);
      if (!address) return;
      return runForDevice(
        address,
        "Pairing…",
        host.bluetooth.pair(address).pipe(Effect.andThen(host.bluetooth.connect(address))),
      );
    }
    if (!action.startsWith(devicePrefix)) return;
    const address = action.slice(devicePrefix.length);
    const device = bluetooth.devices.find((each) => each.address === address);
    if (!device) return;
    return runForDevice(
      device.address,
      device.connected ? "Disconnecting…" : "Connecting…",
      device.connected ? host.bluetooth.disconnect(device.address) : host.bluetooth.connect(device.address),
    );
  },
} satisfies Gary.Menu;
