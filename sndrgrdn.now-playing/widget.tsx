import { Effect, Fiber, host } from "gary:effect";

type Display =
  | { readonly _tag: "Track" }
  | { readonly _tag: "Volume"; readonly level: number; readonly hide: Fiber.Fiber<unknown, unknown> | null };

let display: Display = { _tag: "Track" };

function label(track: Gary.Track) {
  return track.artist ? `${track.artist} · ${track.title}` : track.title;
}

const showVolume = Effect.fn("NowPlaying.showVolume")(function* (level: number) {
  const previous = display._tag === "Volume" ? display.hide : null;
  const self = yield* Effect.fiber;
  display = { _tag: "Volume", level, hide: self };
  if (previous) yield* Fiber.interrupt(previous);
  yield* Effect.sleep("1500 millis");
  if (display._tag === "Volume" && display.hide === self) {
    display = { _tag: "Track" };
  }
});

export default {
  render(state) {
    if (display._tag === "Volume") {
      return (
        <row gap={4} padding={[0, state.theme.spacing.item]} action="open" scrollAction="volume">
          <text key="glyph" fontSize={13} width={20} align="center" color="foreground">{display.level === 0 ? "\u{EEE8}" : "\u{F028}"}</text>
          <text key="text" color="foreground">{`${Math.round(display.level * 100)}%`}</text>
        </row>
      );
    }
    const track = state.nowplaying?.track;
    if (!track?.playing) return null;
    const text = label(track);
    return (
      <row gap={4} padding={[0, state.theme.spacing.item]} action="open" scrollAction="volume" tooltip={text}>
        <text key="glyph" fontSize={13} width={20} align="center" color="foreground">{"\u{F075A}"}</text>
        {state.settings.showTitle === true && <text key="text" color="foreground">{text}</text>}
      </row>
    );
  },

  onAction(action) {
    if (action === "open") return host.toggle().pipe(Effect.catchTag("HostError", (error) => host.log(error.message)));
  },

  onScroll(event, state) {
    if (event.action !== "volume" || event.phase === "momentum" || event.y === 0) return;
    const current = display._tag === "Volume" ? display.level : state.audio?.output?.volume;
    if (current == null) return;
    const next = Math.min(1, Math.max(0, current + event.y * (event.precise ? 0.002 : 0.05)));
    return Effect.gen(function* () {
      yield* host.audio.setVolume(next);
      yield* showVolume(next);
    }).pipe(Effect.catchTag("HostError", (error) => host.log(error.message)));
  },
} satisfies Gary.BarWidget;
