import { Effect, Stream, host } from "gary:effect";
import type { Provider, Window } from "./topic";
import { alarming, clock, duration, pace } from "./usage";

type Theme = Gary.Theme;
type View = "usage" | "choose";

const width = 380;
const heroHeight = 48;
const headHeight = 24;
const captionHeight = 16;
const rowHeight = 20;
const markSize = 16;
const buttonSize = 32;
const thickness = 4;
const tickWidth = 2;
const tickHeight = thickness * 3;
const meterGap = 20;
const valueWidth = 48;
const grey = "mix(foreground, #000000, 0.35)";
const toggleHeight = 32;
const switchWidth = 28;
const switchHeight = 16;

let view: View = "usage";

function percent(value: number) {
  return Math.round(Math.min(100, Math.max(0, value)));
}

function caption(providers: readonly Provider[], view: View) {
  if (view === "choose") return "Choose which agents to track";
  if (providers.length === 0) return "No agents tracked";
  const failed = providers.find((provider) => provider.problem);
  if (failed?.problem && providers.every((provider) => provider.problem)) return failed.problem.message;
  const latest = Math.max(0, ...providers.map((provider) => provider.fetchedAt ?? 0));
  return latest ? `Updated ${clock(latest)}` : "Checking…";
}

function tooltip(window: Window, provider: Provider, now: number) {
  const left = window.resetsAt === null ? 0 : window.resetsAt - now;
  const lines = [left > 0 ? `${window.label}: ${percent(window.percent)}% used · resets in ${duration(left)}` : `${window.label}: ${percent(window.percent)}% used`];
  const paced = pace(window, now);
  if (paced) {
    const difference = Math.round(window.percent - paced.expected);
    const verdict = difference > 0 ? `${difference}% over pace` : difference < 0 ? `${-difference}% under pace` : "On pace";
    lines.push(paced.runsOutIn === null ? `${verdict} · lasts until reset` : `${verdict} · runs out in ${duration(paced.runsOutIn)}`);
  }
  if (provider.problem && provider.fetchedAt) lines.push(`Last updated ${clock(provider.fetchedAt)}`);
  return lines.join("\n");
}

function Divider({ name, theme }: { name: string; theme: Theme }) {
  return (
    <row key={name} height={0}>
      <row key="line" height={1} width={width - 2 * theme.spacing.item} background="border" />
    </row>
  );
}

function Meter({ window, length, now }: { window: Window; length: number; now: number }) {
  const color = alarming(window.percent) ? "bad" : "foreground";
  const top = (tickHeight - thickness) / 2;
  const paced = pace(window, now);
  return (
    <stack key="meter" width={length} height={tickHeight}>
      <row key="track" y={top} width={length} height={thickness} radius={thickness / 2} background="selected" />
      <row key="fill" y={top} width={(length * percent(window.percent)) / 100} height={thickness} radius={thickness / 2} background={color} />
      {paced && (
        <row
          key="pace"
          x={Math.min(length - tickWidth, Math.max(0, (length * paced.expected) / 100 - tickWidth / 2))}
          width={tickWidth}
          height={tickHeight}
          radius={tickWidth / 2}
          background="dim"
        />
      )}
    </stack>
  );
}

function WindowRow({ window, provider, spacing, now }: { window: Window; provider: Provider; spacing: Theme["spacing"]; now: number }) {
  const inner = width - 4 * spacing.item;
  const title = Math.round((inner * 0.3) / 4) * 4;
  const left = window.resetsAt === null ? 0 : window.resetsAt - now;
  return (
    <row key={window.label} height={rowHeight} gap={0} padding={[0, spacing.item]} tooltip={tooltip(window, provider, now)}>
      <text key="title" width={title} fontSize={12} color="foreground" truncate="tail">{window.label}</text>
      <Meter window={window} length={inner - title - meterGap - valueWidth} now={now} />
      <text key="value" width={meterGap + valueWidth} align="trailing" fontSize={12} color="dim">{duration(left)}</text>
    </row>
  );
}

function Section({ provider, theme, now }: { provider: Provider; theme: Theme; now: number }) {
  const { spacing } = theme;
  const { problem } = provider;
  const empty = provider.fetchedAt === null ? "Checking…" : "No limits reported";
  return (
    <column key={provider.id} gap={spacing.item}>
      <row key="head" height={headHeight} padding={[0, spacing.item]} gap={spacing.item}>
        <image key="mark" path={`assets/${provider.id}.svg`} width={markSize} height={markSize} color="foreground" />
        <text key="name" font="strong" color="foreground">{provider.name}</text>
        <spacer />
        {provider.plan !== null && <text key="plan" fontSize={11} color="dim">{provider.plan}</text>}
      </row>
      {problem?.kind === "signed-out" && (
        <text key="problem" height={captionHeight} padding={[0, spacing.item]} fontSize={11} color="bad" tooltip={problem.message}>Sign-in required</text>
      )}
      {(problem?.kind === "unavailable" || problem?.kind === "rate-limited") && (
        <text key="problem" height={captionHeight} padding={[0, spacing.item]} fontSize={11} color="dim">{problem.message}</text>
      )}
      {provider.windows.map((window) => <WindowRow window={window} provider={provider} spacing={spacing} now={now} />)}
      {!problem && provider.windows.length === 0 && (
        <text key="empty" height={captionHeight} padding={[0, spacing.item]} fontSize={11} color="dim">{empty}</text>
      )}
    </column>
  );
}

function HeroButton({ name, glyph, tip, radius, active }: { name: string; glyph: string; tip: string; radius: number; active?: boolean }) {
  return (
    <text
      key={name}
      action={name}
      tooltip={tip}
      width={buttonSize}
      height={buttonSize}
      align="center"
      radius={radius}
      fontSize={16}
      color={active ? "accent" : grey}
      background={`alpha(${grey}, 0.12)`}
      hovered={{ color: "accent", border: { color: "accent" } }}
    >
      {glyph}
    </text>
  );
}

function Toggle({ provider, theme }: { provider: Provider; theme: Theme }) {
  const { spacing, radius } = theme;
  return (
    <row
      key={provider.id}
      action={`toggle:${provider.id}`}
      height={toggleHeight}
      width={width - 2 * spacing.item}
      padding={[0, spacing.item]}
      gap={spacing.item}
      radius={Math.max(0, radius.surface - spacing.item)}
      hovered={{ background: "hover" }}
    >
      <image key="mark" path={`assets/${provider.id}.svg`} width={markSize} height={markSize} color={provider.enabled ? "foreground" : "dim"} />
      <text key="name" color={provider.enabled ? "foreground" : "dim"}>{provider.name}</text>
      <spacer />
      <stack key="switch" width={switchWidth} height={switchHeight}>
        <row key="track" width={switchWidth} height={switchHeight} radius={switchHeight / 2} background={provider.enabled ? "foreground" : "selected"} />
        <row
          key="knob"
          x={provider.enabled ? switchWidth - switchHeight + 2 : 2}
          y={2}
          width={switchHeight - 4}
          height={switchHeight - 4}
          radius={(switchHeight - 4) / 2}
          background={provider.enabled ? "background" : "dim"}
        />
      </stack>
    </row>
  );
}

const callService = (method: string, ...args: string[]) =>
  host.call(method, ...args).pipe(
    Effect.catchTag("HostError", (error) => Effect.ignore(host.log(`${method} failed: ${error.message}`))),
  );

export default {
  surface: { attach: true, anchors: { top: true, right: true }, margins: { top: 4, right: 4 } },

  effect: Effect.all([callService("refreshIfStale"), Stream.runDrain(Stream.tick("1 minute"))], { concurrency: "unbounded", discard: true }),

  render(state) {
    const { theme } = state;
    const { spacing, radius } = theme;
    const all = state["sndrgrdn.agents"]?.providers ?? [];
    const providers = all.filter((provider) => provider.enabled);
    const now = Date.now();
    const choosing = view === "choose";
    return (
      <column width={width} padding={[spacing.item, spacing.item, spacing.section, spacing.item]} gap={spacing.section}>
        <row key="hero" height={heroHeight} padding={[0, spacing.item]} gap={spacing.item}>
          <text key="glyph" fontSize={24} width={32} align="center" color="foreground">{"\u{F16A3}"}</text>
          <column key="labels" gap={0}>
            <text key="title" style="title">Agents</text>
            <text key="caption" fontSize={11} color="dim">{caption(providers, view)}</text>
          </column>
          <spacer />
          <row key="buttons" gap={spacing.item}>
            <HeroButton name="choose" glyph={"\u{F0493}"} tip={choosing ? "Done" : "Choose agents"} radius={radius.control} active={choosing} />
            <HeroButton name="refresh" glyph={"\u{F0450}"} tip="Refresh" radius={radius.control} />
          </row>
        </row>
        {choosing && <Divider name="divider-choose" theme={theme} />}
        {choosing && (
          <column key="choose" gap={0}>
            {all.map((provider) => <Toggle provider={provider} theme={theme} />)}
          </column>
        )}
        {!choosing && providers.flatMap((provider) => [
          <Divider name={`divider-${provider.id}`} theme={theme} />,
          <Section provider={provider} theme={theme} now={now} />,
        ])}
      </column>
    );
  },

  onAction(action) {
    if (action === "refresh") return callService("refresh");
    if (action === "choose") return Effect.sync(() => { view = view === "choose" ? "usage" : "choose"; });
    if (action.startsWith("toggle:")) return callService("toggle", action.slice("toggle:".length));
  },
} satisfies Gary.Menu;
