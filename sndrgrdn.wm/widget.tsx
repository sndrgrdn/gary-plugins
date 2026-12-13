import { Effect, host } from "gary:effect";
import type { Workspace } from "./topic";

function label(workspace: Workspace): Gary.Node {
  const glyph = workspace.layout === "accordion" ? "󰝥" : "󱓻";
  return (
    <text
      key={String(workspace.number)}
      action={String(workspace.number)}
      rightAction="menu"
      color={!workspace.focused && workspace.empty ? "alpha(foreground, 0.5)" : "foreground"}
      width={20}
      align="center"
    >
      {workspace.focused ? glyph : workspace.number}
    </text>
  );
}

export default {
  render(state) {
    const topic = state["sndrgrdn.wm"];
    const workspaces = topic?.displays.find((display) => display.uuid === state.display?.id)?.workspaces ?? [];
    const mode = topic?.mode && topic.mode !== "main" ? topic.mode : null;
    return (
      <row gap={0} rightAction="menu">
        {workspaces.map(label)}
        {mode ? <text key="mode" rightAction="menu" color="accent" padding={[0, 4]}>{mode}</text> : null}
      </row>
    );
  },

  onAction(action) {
    if (action === "menu") return host.toggle();
    Effect.runFork(host.exec(["gary-wm", "workspace", action]));
  },
} satisfies Gary.BarWidget;
