import { Data, Effect, Option, Schema, Semaphore, Stream, host, topic } from "gary:effect";
import { compose, parseBass, presetById } from "./presets";
import type { Topic } from "./topic";

type ConnectedOutput = NonNullable<Topic["output"]>;
type Output = Topic["output"];

const StoredChoice = Schema.Struct({
  preset: Schema.String,
  bass: Schema.Number,
});

type Choice = typeof StoredChoice.Type;

type EqualizerState =
  | { readonly _tag: "Disconnected"; readonly problem: string | null }
  | { readonly _tag: "Connected"; readonly output: ConnectedOutput; readonly choice: Choice; readonly problem: string | null };

class NoOutputError extends Data.TaggedError("NoOutputError")<{
  readonly message: string;
}> {}

const off: Choice = { preset: "off", bass: 0 };
const decodeStoredChoice = Schema.decodeUnknownOption(StoredChoice);
const lock = Semaphore.makeUnsafe(1);

let state: EqualizerState = { _tag: "Disconnected", problem: null };

function parseChoices(raw: Gary.Json | undefined): Record<string, Choice> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const valid: Record<string, Choice> = {};
  for (const [id, entry] of Object.entries(raw)) {
    const parsed = decodeStoredChoice(entry);
    if (Option.isSome(parsed)) {
      valid[id] = {
        preset: presetById(parsed.value.preset).id,
        bass: parseBass(parsed.value.bass),
      };
    }
  }
  return valid;
}

const readChoices: Effect.Effect<Record<string, Choice>> = host.storage.get("outputs").pipe(
  Effect.map(parseChoices),
  Effect.catchTag("HostError", (error) =>
    host.log(`storage read failed: ${error.message}`).pipe(
      Effect.ignore,
      Effect.as<Record<string, Choice>>({}),
    ),
  ),
);

function toTopic(current: EqualizerState): Topic {
  if (current._tag === "Disconnected") {
    return { output: null, preset: off.preset, bass: off.bass, problem: current.problem };
  }
  return { output: current.output, preset: current.choice.preset, bass: current.choice.bass, problem: current.problem };
}

const publish = Effect.suspend(() =>
  host.publish(toTopic(state)).pipe(
    Effect.catchTag("HostError", (error) => host.log(`publish failed: ${error.message}`).pipe(Effect.ignore)),
  ),
);

const apply = Effect.gen(function* () {
  const equalizer = state._tag === "Connected" ? compose(presetById(state.choice.preset), state.choice.bass) : null;
  const problem = yield* host.audio.setEqualizer(equalizer).pipe(
    Effect.as<string | null>(null),
    Effect.catchTag("HostError", (error) => Effect.succeed<string | null>(error.message)),
  );
  state = { ...state, problem };
  yield* publish;
});

const syncOutput = (next: Output) =>
  lock.withPermit(
    Effect.gen(function* () {
      if (next) {
        const stored = yield* readChoices;
        state = { _tag: "Connected", output: next, choice: stored[next.id] ?? off, problem: state.problem };
      } else {
        state = { _tag: "Disconnected", problem: state.problem };
      }
      yield* apply;
    }),
  );

const choose = (update: (current: Choice) => Choice) =>
  lock.withPermit(
    Effect.gen(function* () {
      if (state._tag === "Disconnected") {
        return yield* new NoOutputError({ message: "there is no output device" });
      }
      const nextChoice = update(state.choice);
      state = { ...state, choice: nextChoice };
      const stored = yield* readChoices;
      yield* host.storage.set("outputs", { ...stored, [state.output.id]: nextChoice }).pipe(
        Effect.catchTag("HostError", (error) => host.log(`storage write failed: ${error.message}`).pipe(Effect.ignore)),
      );
      yield* apply;
    }),
  );

const outputs = topic("audio").pipe(
  Stream.map((audio): Output => (audio.output ? { id: audio.output.id, name: audio.output.name } : null)),
  Stream.changesWith((previous, next) => previous?.id === next?.id),
);

export default {
  effect: Stream.runForEach(outputs, syncOutput),

  methods: {
    select: (preset: string) => choose((current) => ({ ...current, preset: presetById(preset).id })),
    bass: (gain: string) => choose((current) => ({ ...current, bass: parseBass(gain) })),
  },
} satisfies Gary.Service;
