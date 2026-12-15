import { Effect, host } from "gary:effect";
import type { HostError } from "gary:effect";

export function level(device: Gary.AudioDeviceState | null | undefined): number {
  return device?.muted ? 0 : device?.volume ?? 0;
}

export function isAudible(audio: Gary.Audio | undefined): boolean {
  return (audio?.output != null && !audio.output.muted) || (audio?.input != null && !audio.input.muted);
}

export function toggleAllMuted(audio: Gary.Audio): Effect.Effect<void, HostError> {
  const mute = isAudible(audio);
  return Effect.gen(function* () {
    if (audio.output) yield* host.audio.setMuted(mute);
    if (audio.input) yield* host.audio.setMuted(mute, "input");
  });
}

export function setChannelVolume(
  device: Gary.AudioDeviceState | null | undefined,
  volume: number,
  scope: Gary.AudioScope = "output",
): Effect.Effect<void, HostError> {
  return Effect.gen(function* () {
    if (device?.muted) yield* host.audio.setMuted(false, scope);
    yield* host.audio.setVolume(volume, scope);
  });
}
