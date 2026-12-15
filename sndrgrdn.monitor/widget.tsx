import { Effect, host } from "gary:effect";
import { clampBrightness, controlledDisplays, displayGlyph } from "./displays";

const preciseScrollStep = 0.002;
const coarseScrollStep = 0.05;

export default {
  render(state) {
    return (
      <text action="toggle" scrollAction="brightness" fontSize={13} width={28} align="center" color="foreground">
        {displayGlyph(state.brightness)}
      </text>
    );
  },

  onAction(action) {
    if (action === "toggle") return host.toggle();
  },

  onScroll(event, state) {
    if (event.action !== "brightness" || event.phase === "momentum" || event.y === 0) return;
    const displays = controlledDisplays(state.brightness);
    const display = displays.find((each) => each.builtin) ?? displays[0];
    if (!display) return;
    const step = event.precise ? preciseScrollStep : coarseScrollStep;
    const value = clampBrightness(display.brightness + event.y * step);
    return host.brightness.set(value, display.id).pipe(
      Effect.catchTag("HostError", (error) => host.log(error.message)),
    );
  },
} satisfies Gary.BarWidget;
