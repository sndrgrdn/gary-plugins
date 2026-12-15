import { Effect, Stream, host, topic } from "gary:effect";
import type { Session } from "./topic";

export const ring = "M12 2 A10 10 0 1 1 11.99 2";

export function left(session: Session, now: number) {
  return Math.max(0, session.endsAt - now);
}

export function progress(session: Session | null | undefined, remaining: number) {
  return session && session.length > 0 ? Math.min(1, remaining / session.length) : 0;
}

export function format(milliseconds: number) {
  const seconds = Math.ceil(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const clock = `${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return hours ? `${hours}:${clock}` : clock;
}

export function call(method: "start" | "stop" | "add", ...args: string[]) {
  return host
    .call(method, ...args)
    .pipe(Effect.catchTag("HostError", (error) => host.log(`${method} failed: ${error.message}`)));
}

export const ticking = Stream.zipLatest(topic("sndrgrdn.focus-timer"), topic("session")).pipe(
  Stream.map(([{ session }, { locked }]) => Boolean(session && !locked)),
  Stream.changes,
  Stream.switchMap((active) => (active ? Stream.tick("1 second") : Stream.empty)),
  Stream.runDrain,
);
