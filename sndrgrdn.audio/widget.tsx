import { Effect, host } from "gary:effect";
import type { HostError } from "gary:effect";
import { level, setChannelVolume, toggleAllMuted } from "./audio";
import { glyph } from "./glyph";

function run(effect: Effect.Effect<unknown, HostError>): Effect.Effect<void> {
  return effect.pipe(
    Effect.catchTag("HostError", (error) => Effect.ignore(host.log(error.message))),
    Effect.asVoid,
  );
}

export default {
  render(state) {
    return <text action="toggle" rightAction="mute" scrollAction="volume" fontSize={13} width={28} align="center" color="foreground">{glyph(state.audio?.output)}</text>;
  },

  onAction(action, _payload, state) {
    if (action === "toggle") return run(host.toggle());
    const audio = state.audio;
    if (action !== "mute" || (!audio?.output && !audio?.input)) return;
    return run(toggleAllMuted(audio));
  },

  onScroll(event, state) {
    const output = state.audio?.output;
    if (event.action !== "volume" || event.phase === "momentum" || event.y === 0 || output?.volume == null) return;
    const step = event.precise ? 0.002 : 0.05;
    const volume = Math.min(1, Math.max(0, level(output) + event.y * step));
    return run(setChannelVolume(output, volume));
  },
} satisfies Gary.BarWidget;
