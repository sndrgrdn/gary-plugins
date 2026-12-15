import { Data, Deferred, Effect, Option, Schema, Stream, SubscriptionRef, host, settings } from "gary:effect";
import type { Mode, Session } from "./topic";

const ModeArgument = Schema.Literals(["focus", "break"]);
const Seconds = Schema.FiniteFromString.pipe(Schema.check(Schema.isGreaterThan(0)));
const Minutes = Schema.FiniteFromString;
const StoredSession = Schema.Struct({
  mode: ModeArgument,
  endsAt: Schema.Finite,
  length: Schema.Finite.pipe(Schema.check(Schema.isGreaterThan(0))),
});

class SoundFailed extends Data.TaggedError("SoundFailed")<{ readonly message: string }> {}

const lengths: Record<Mode, number> = { focus: 25 * 60_000, break: 5 * 60_000 };
const sound = String(settings.sound ?? "/System/Library/Sounds/Glass.aiff");
const volume = String(settings.volume ?? 1);

const now = Effect.clockWith((clock) => clock.currentTimeMillis);
const sessionRef = Deferred.makeUnsafe<SubscriptionRef.SubscriptionRef<Session | null>>();

function begin(mode: Mode, length: number, currentTime: number): Session {
  return { mode, endsAt: currentTime + length, length };
}

function extend(current: Session | null, change: number, currentTime: number): Session | null {
  if (!current) return change > 0 ? begin("focus", change, currentTime) : null;
  if (current.endsAt + change <= currentTime) return null;
  return { ...current, endsAt: current.endsAt + change, length: current.length + change };
}

const update = (next: (current: Session | null, currentTime: number) => Session | null) =>
  Effect.gen(function* () {
    const ref = yield* Deferred.await(sessionRef);
    const currentTime = yield* now;
    return yield* SubscriptionRef.updateAndGet(ref, (current) => next(current, currentTime));
  });

const load = Effect.gen(function* () {
  const raw = yield* host.storage.get("session").pipe(
    Effect.catchTag("HostError", (error) =>
      Effect.as(host.log(`loading the session failed: ${error.message}`), undefined),
    ),
  );
  const stored = Option.getOrNull(Schema.decodeUnknownOption(StoredSession)(raw));
  const currentTime = yield* now;
  return stored && stored.endsAt > currentTime ? stored : null;
});

const chime = Effect.fn("FocusTimer.chime")(
  function* (ended: Session) {
    const result = yield* host.exec(["afplay", "-v", volume, sound]);
    if (result.status !== 0) {
      return yield* new SoundFailed({ message: result.stderr.trim() || `exit status ${result.status}` });
    }
    yield* host.log(`${ended.mode} ended, played ${sound} at volume ${volume}`);
  },
  Effect.catch((error) => host.log(`end sound failed: ${error.message}`)),
);

const persist = (ref: SubscriptionRef.SubscriptionRef<Session | null>) =>
  SubscriptionRef.changes(ref).pipe(
    Stream.runForEach((current) =>
      Effect.gen(function* () {
        yield* host.storage
          .set("session", current ?? undefined)
          .pipe(Effect.catchTag("HostError", (error) => host.log(`saving the session failed: ${error.message}`)));
        yield* host
          .publish({ session: current })
          .pipe(Effect.catchTag("HostError", (error) => host.log(`publishing the session failed: ${error.message}`)));
      }),
    ),
  );

const alarm = (ref: SubscriptionRef.SubscriptionRef<Session | null>) =>
  SubscriptionRef.changes(ref).pipe(
    Stream.switchMap((current) =>
      current
        ? Stream.fromEffect(
            Effect.gen(function* () {
              const delay = Math.max(0, current.endsAt - (yield* now));
              yield* Effect.sleep(delay);
              return current;
            }),
          )
        : Stream.empty,
    ),
    Stream.runForEach((ended) =>
      Effect.gen(function* () {
        const cleared = yield* SubscriptionRef.modify(ref, (current) =>
          current === ended ? [true, null] : [false, current],
        );
        if (cleared) yield* Effect.forkScoped(chime(ended));
      }),
    ),
  );

export default {
  effect: Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make<Session | null>(yield* load);
    yield* Deferred.succeed(sessionRef, ref);
    yield* Effect.all([persist(ref), alarm(ref)], { concurrency: "unbounded", discard: true });
  }),

  methods: {
    start: Effect.fn("FocusTimer.start")(function* (mode?: string, seconds?: string) {
      const decodedMode = yield* Schema.decodeUnknownEffect(ModeArgument)(mode);
      const length =
        seconds === undefined
          ? lengths[decodedMode]
          : (yield* Schema.decodeUnknownEffect(Seconds)(seconds)) * 1000;
      return yield* update((_, currentTime) => begin(decodedMode, length, currentTime));
    }),
    stop: () => update(() => null),
    add: Effect.fn("FocusTimer.add")(function* (minutes?: string) {
      const change = (yield* Schema.decodeUnknownEffect(Minutes)(minutes)) * 60_000;
      return yield* update((current, currentTime) => extend(current, change, currentTime));
    }),
  },
} satisfies Gary.Service;
