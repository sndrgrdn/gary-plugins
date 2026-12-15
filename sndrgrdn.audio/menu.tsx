import { Effect, host } from "gary:effect";
import type { HostError } from "gary:effect";
import { isAudible, level, setChannelVolume, toggleAllMuted } from "./audio";
import { glyph, headphones } from "./glyph";

type Theme = Gary.Theme;
type Scope = Gary.AudioScope;

const width = 320;
const rowHeight = 32;
const headerHeight = 24;
const iconWidth = 20;
const nameWidth = 92;
const airplayGlyph = "\u{F101E}";
const camera = /camera|webcam/i;

let problem: string | null = null;
let airplay: Gary.AirPlayTarget[] | null = null;

function run(effect: Effect.Effect<unknown, HostError>): Effect.Effect<void> {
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

function isScope(value: string): value is Scope {
  return value === "output" || value === "input";
}

function loadAirPlay() {
  return Effect.gen(function* () {
    airplay = yield* host.audio.airplay();
  });
}

function selectAirPlay(name: string) {
  return Effect.gen(function* () {
    const previous = airplay;
    const next = previous?.map((speaker) => ({ ...speaker, selected: speaker.name === name })) ?? null;
    airplay = next;
    yield* host.audio.selectAirPlay(name).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          if (airplay === next) airplay = previous;
        }),
      ),
    );
  });
}

function selectDevice(id: string, scope: Scope) {
  return Effect.gen(function* () {
    yield* host.audio.setDefaultDevice(id, scope);
    if (scope === "output") {
      airplay = airplay?.map((speaker) => ({ ...speaker, selected: false })) ?? null;
    }
  });
}

function status(output: Gary.AudioDeviceState | null | undefined) {
  if (!output) return "No output";
  return output.muted ? "Muted" : null;
}

function deviceGlyph(device: Gary.AudioDeviceSummary, scope: Scope) {
  if (headphones.test(device.name)) return "\u{F02CB}";
  if (device.transport === "bluetooth") return "\u{F00AF}";
  if (device.transport === "airplay") return airplayGlyph;
  if (device.transport === "hdmi" || device.transport === "displayport") return "\u{F0379}";
  if (device.transport === "continuity" || camera.test(device.name)) return "\u{F05A0}";
  return scope === "output" ? "\u{F04C3}" : "\u{F036C}";
}

function contentWidth({ spacing }: Theme) {
  return width - 2 * spacing.item;
}

function rowRadius({ radius, spacing }: Theme) {
  return Math.max(0, radius.surface - spacing.item);
}

function Divider({ name, theme }: { name: string; theme: Theme }) {
  return (
    <row key={name} height={0}>
      <row key="line" height={1} width={contentWidth(theme)} background="border" />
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

function Choice({ id, glyph, name, action, current, theme }: { id: string; glyph: string; name: string; action: string; current: boolean; theme: Theme }) {
  const { spacing } = theme;
  return (
    <row
      key={id}
      height={rowHeight}
      padding={[0, spacing.item]}
      radius={rowRadius(theme)}
      width={contentWidth(theme)}
      action={action}
      background={current ? "selected" : undefined}
      hovered={current ? undefined : { background: "hover" }}
    >
      <text key="icon" font="icon" fontSize={15} width={iconWidth} align="center" y={0.5} color="foreground">{glyph}</text>
      <text key="name" color="foreground" font={current ? "strong" : undefined}>{name}</text>
    </row>
  );
}

function Channel({ scope, state }: { scope: Scope; state: Gary.State }) {
  const { theme } = state;
  const { spacing } = theme;
  const now = state.audio?.[scope];
  const speakers = scope === "output" ? airplay ?? [] : [];
  const devices = (state.audio?.devices ?? []).filter((device) => device[scope] && !(speakers.length && device.transport === "airplay"));
  if (!now && !devices.length) return null;
  return (
    <column key={scope} gap={0}>
      <row key="header" height={headerHeight} padding={[0, spacing.item]} width={contentWidth(theme)}>
        <text key="title" fontSize={11} font="strong" color="dim">{scope.toUpperCase()}</text>
        <spacer />
        <text key="percent" fontSize={11} font="strong" color="dim">{now?.volume == null ? "–" : `${Math.round(level(now) * 100)}%`}</text>
      </row>
      {now?.volume != null ? (
        <row key="slider" height={rowHeight} padding={[0, spacing.item]}>
          <slider value={level(now)} action={`${scope}:volume`} rightAction={`${scope}:mute`} width={width - 4 * spacing.item} color="foreground" />
        </row>
      ) : null}
      {devices.map((device) => (
        <Choice id={device.id} glyph={deviceGlyph(device, scope)} name={device.name} action={`${scope}:device:${device.id}`} current={device.id === now?.id} theme={theme} />
      ))}
      {speakers.map((speaker) => (
        <Choice id={`airplay-${speaker.name}`} glyph={airplayGlyph} name={speaker.name} action={`airplay:${speaker.name}`} current={speaker.selected} theme={theme} />
      ))}
      {scope === "output" && airplay === null ? (
        <Choice id="airplay" glyph={airplayGlyph} name="AirPlay Speakers…" action="airplay" current={false} theme={theme} />
      ) : null}
    </column>
  );
}

function AppVolume({ app, theme }: { app: Gary.AudioApp; theme: Theme }) {
  const { spacing } = theme;
  return (
    <row key={`app-${app.pid}`} height={rowHeight} padding={[0, spacing.item]} width={contentWidth(theme)} gap={spacing.item}>
      {app.path ? <image key="icon" path={app.path} width={iconWidth} height={iconWidth} /> : <text key="icon" font="icon" fontSize={15} width={iconWidth} align="center" y={0.5} color="dim">{"\u{F147D}"}</text>}
      <text key="name" width={nameWidth} lines={1} truncate="tail">{app.name}</text>
      <slider key="volume" value={app.volume} action={`app:${app.pid}`} width={width - 6 * spacing.item - iconWidth - nameWidth} color="foreground" />
    </row>
  );
}

function Apps({ state }: { state: Gary.State }) {
  const { theme } = state;
  const { spacing } = theme;
  const apps = state.audio?.apps ?? [];
  if (!apps.length) return null;
  return (
    <column key="apps" gap={0}>
      <row key="header" height={headerHeight} padding={[0, spacing.item]} width={contentWidth(theme)}>
        <text key="title" fontSize={11} font="strong" color="dim">APPS</text>
      </row>
      {apps.map((app) => <AppVolume app={app} theme={theme} />)}
    </column>
  );
}

export default {
  surface: { attach: true, anchors: { top: true, right: true }, margins: { top: 4, right: 4 } },

  render(state) {
    const { theme } = state;
    const { spacing } = theme;
    const { output, input } = state.audio ?? {};
    const audible = isAudible(state.audio);
    const label = status(output);
    return (
      <column width={width} padding={spacing.item} gap={spacing.item}>
        <row key="hero" height={rowHeight + 2 * spacing.item} padding={[0, spacing.item]}>
          <text key="icon" font="icon" fontSize={22} width={28} align="center" y={0.5} color="foreground" opacity={audible ? 1 : 0.5}>{glyph(output)}</text>
          <column key="labels" gap={0}>
            <text key="title" style="title">Audio</text>
            {label ? <text key="status" fontSize={11} color="dim">{label.toUpperCase()}</text> : null}
          </column>
          <spacer />
          <Switch on={audible} action="mute" tooltip={audible ? "Mute" : "Unmute"} />
        </row>
        <Divider name="divider-output" theme={theme} />
        <Channel scope="output" state={state} />
        {state.audio?.apps.length ? <Divider name="divider-apps" theme={theme} /> : null}
        <Apps state={state} />
        {input || state.audio?.devices.some((device) => device.input) ? <Divider name="divider-input" theme={theme} /> : null}
        <Channel scope="input" state={state} />
        {problem ? <text key="problem" style="bad" fontSize={11} padding={[0, spacing.item]}>{problem}</text> : null}
      </column>
    );
  },

  onAction(action, payload, state) {
    const audio = state.audio;
    if (!audio) return;
    if (action === "mute") return run(toggleAllMuted(audio));
    if (action === "airplay") return run(loadAirPlay());
    if (action.startsWith("airplay:")) return run(selectAirPlay(action.slice("airplay:".length)));
    if (action.startsWith("app:")) {
      const pid = Number(action.slice("app:".length));
      if (typeof payload !== "number" || !Number.isInteger(pid)) return;
      return run(host.audio.setAppVolume(pid, payload));
    }
    const [scope, verb] = action.split(":");
    if (!isScope(scope)) return;
    const now = audio[scope];
    if (verb === "volume" && typeof payload === "number") return run(setChannelVolume(now, payload, scope));
    if (verb === "mute" && now) return run(host.audio.setMuted(!now.muted, scope));
    if (verb === "device") {
      const id = action.slice(`${scope}:device:`.length);
      if (id) return run(selectDevice(id, scope));
    }
  },
} satisfies Gary.Menu;
