import { Effect, host } from "gary:effect";
import { batteryGlyph, hasBattery } from "./battery";

const lowBatteryThreshold = 20;

export default {
  render(state) {
    const battery = state.battery;
    if (!hasBattery(battery)) return null;
    const color = battery.source === "battery" && battery.percent <= lowBatteryThreshold ? "bad" : "foreground";
    return (
      <row action="toggle" gap={4}>
        <text key="glyph" fontSize={13} width={28} align="center" color={color}>{batteryGlyph(battery)}</text>
        {state.settings.showPercentage === true && <text key="percent" color={color}>{battery.percent}%</text>}
      </row>
    );
  },

  onAction(action) {
    if (action !== "toggle") return;
    return host.toggle().pipe(Effect.catchTag("HostError", (error) => host.log(error.message).pipe(Effect.ignore)));
  },
} satisfies Gary.BarWidget;
