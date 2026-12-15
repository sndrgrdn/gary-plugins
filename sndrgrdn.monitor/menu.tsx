import { Effect, host } from "gary:effect";
import { clampBrightness, controlledDisplays, displayGlyph, type ControlledDisplay } from "./displays";

type Spacing = Gary.Theme["spacing"];

const width = 320;
const rowHeight = 32;
const headerHeight = 24;
const brightnessActionPrefix = "brightness:";

let problem: string | null = null;

function displayTitle(display: ControlledDisplay, multiple: boolean): string {
  if (!multiple) return "Brightness";
  return display.name ?? (display.builtin ? "Built-in display" : "Display");
}

function Divider({ name, spacing }: { name: string; spacing: Spacing }) {
  return (
    <row key={name} height={0}>
      <row key="line" height={1} width={width - 2 * spacing.item} background="border" />
    </row>
  );
}

function Display({ display, title, spacing }: { display: ControlledDisplay; title: string; spacing: Spacing }) {
  return (
    <column key={display.id} gap={0}>
      <row key="header" height={headerHeight} padding={[0, spacing.item]} width={width - 2 * spacing.item}>
        <text key="title" fontSize={11} font="strong" color="dim">{title.toUpperCase()}</text>
        <spacer />
        <text key="percent" fontSize={11} font="strong" color="dim">{`${Math.round(display.brightness * 100)}%`}</text>
      </row>
      <row key="slider" height={rowHeight} padding={[0, spacing.item]}>
        <slider value={display.brightness} action={`${brightnessActionPrefix}${display.id}`} width={width - 4 * spacing.item} color="foreground" />
      </row>
    </column>
  );
}

export default {
  surface: { attach: true, anchors: { top: true, right: true }, margins: { top: 4, right: 4 } },

  render(state) {
    const { spacing } = state.theme;
    const controlled = controlledDisplays(state.brightness);
    return (
      <column width={width} padding={spacing.item} gap={spacing.item}>
        <row key="hero" height={rowHeight + 2 * spacing.item} padding={[0, spacing.item]}>
          <text key="icon" font="icon" fontSize={22} width={28} align="center" y={0.5} color="foreground">{displayGlyph(state.brightness)}</text>
          <column key="labels" gap={0}>
            <text key="title" style="title">Display</text>
            {controlled.length ? null : <text key="status" fontSize={11} color="dim">FIXED BRIGHTNESS</text>}
          </column>
        </row>
        {controlled.length ? <Divider name="divider" spacing={spacing} /> : null}
        {controlled.map((display) => (
          <Display display={display} title={displayTitle(display, controlled.length > 1)} spacing={spacing} />
        ))}
        {problem ? <text key="problem" style="bad" fontSize={11} padding={[0, spacing.item]}>{problem}</text> : null}
      </column>
    );
  },

  onAction(action, payload) {
    if (!action.startsWith(brightnessActionPrefix) || typeof payload !== "number") return;
    const displayId = action.slice(brightnessActionPrefix.length);
    if (!displayId) return;
    return Effect.gen(function* () {
      problem = null;
      yield* host.brightness.set(clampBrightness(payload), displayId);
    }).pipe(
      Effect.catchTag("HostError", (error) => Effect.sync(() => { problem = error.message; })),
    );
  },
} satisfies Gary.Menu;
