import { host } from "gary:effect";
import { call, format, left, progress, ring, ticking } from "./countdown";

const pointsPerStep = 24;
const slot = 20;
const ringSize = 12;

let travel = 0;

export default {
  effect: ticking,

  render(state) {
    const session = state["sndrgrdn.focus-timer"]?.session;
    const remaining = session ? left(session, Date.now()) : 0;
    const paths: Gary.Shape["paths"] = [{ d: ring, stroke: "alpha(foreground, 0.25)", lineWidth: 4 }];
    if (session) paths.push({ d: ring, stroke: "foreground", lineWidth: 4, cap: "round", trim: [0, progress(session, remaining)] });
    return (
      <row
        gap={4}
        action="open"
        scrollAction="adjust"
        tooltip={session ? `${session.mode === "focus" ? "Focus" : "Break"}, scroll to add or remove 5 minutes` : "Scroll to focus for 5 minutes"}
      >
        <row key="ring" width={slot} align="center">
          <shape key="shape" width={ringSize} height={ringSize} viewBox={[24, 24]} paths={paths} />
        </row>
        {session && <text key="left">{format(remaining)}</text>}
      </row>
    );
  },

  onAction(action) {
    if (action === "open") return host.toggle();
  },

  onScroll(event) {
    if (event.action !== "adjust" || event.phase === "momentum") return;
    if (event.phase === "began") travel = 0;
    travel += event.precise ? event.y / pointsPerStep : Math.sign(event.y);
    const steps = Math.trunc(travel);
    travel -= steps;
    if (steps) return call("add", String(steps * 5));
  },
} satisfies Gary.BarWidget;
