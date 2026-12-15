import { Effect, Stream, host, topic } from "gary:effect";
import type { HostError } from "gary:effect";

type Indicator = {
  key: string;
  glyph: string;
  tooltip: string;
  text?: string;
  click?: Effect.Effect<unknown, HostError>;
};

const pad = (n: number) => String(n).padStart(2, "0");

function remaining(endsAt: number) {
  const seconds = Math.ceil(Math.max(0, endsAt - Date.now()) / 1000);
  const hours = Math.floor(seconds / 3600);
  const clock = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
  return hours ? `${hours}:${clock}` : clock;
}

const menuCommand = (command: string) => host.call({ plugin: "sndrgrdn.menu" }, "run", command);

const stopRecording = menuCommand("record-stop");
const toggleTimer = host.toggle("sndrgrdn.focus-timer");
const allowSleep = menuCommand("awake");

const timerTick = Stream.zipLatestWith(
  topic("sndrgrdn.focus-timer"),
  topic("session"),
  ({ session }, { locked }) => Boolean(session) && !locked,
).pipe(
  Stream.changes,
  Stream.switchMap((ticking) => (ticking ? Stream.tick("1 second") : Stream.empty)),
  Stream.runDrain,
);

function active(state: Gary.State): Indicator[] {
  const menu = state["sndrgrdn.menu"];
  const session = state["sndrgrdn.focus-timer"]?.session;
  const focus = state.focus;
  const indicators: Indicator[] = [];
  if (menu?.recording) {
    indicators.push({ key: "recording", glyph: "\u{F0EC2}", tooltip: "Stop recording", click: stopRecording });
  }
  if (session) {
    const isFocus = session.mode === "focus";
    indicators.push({
      key: "timer",
      glyph: isFocus ? "\u{F13AB}" : "\u{F0176}",
      tooltip: isFocus ? "Focus session" : "Break",
      text: remaining(session.endsAt),
      click: toggleTimer,
    });
  }
  if (focus?.active) {
    indicators.push({ key: "focus", glyph: "\u{F009B}", tooltip: focus.name || "Do Not Disturb" });
  }
  if (menu?.awake) {
    indicators.push({ key: "awake", glyph: "\u{EF59}", tooltip: "Staying awake; click to allow sleep", click: allowSleep });
  }
  return indicators;
}

export default {
  effect: timerTick,

  render(state) {
    const indicators = active(state);
    if (!indicators.length) return null;
    return (
      <row gap={0} padding={[0, 4]}>
        {indicators.map(({ key, glyph, tooltip, text, click }) => (
          <row key={key} gap={4} tooltip={tooltip} action={click ? key : undefined}>
            <text key="glyph" fontSize={13} width={20} align="center" color="foreground">{glyph}</text>
            {text !== undefined && <text key="text" color="foreground">{text}</text>}
          </row>
        ))}
      </row>
    );
  },

  onAction(action, _payload, state) {
    const click = active(state).find(({ key }) => key === action)?.click;
    if (!click) return;
    return click.pipe(Effect.catchTag("HostError", (error) => host.log(`${action} failed: ${error.message}`)));
  },
} satisfies Gary.BarWidget;
