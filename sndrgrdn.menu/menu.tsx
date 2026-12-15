import { Effect, host } from "gary:effect";
import type { Command } from "./service";
import type { Topic } from "./topic";

type Leaf = { label: string; icon: string; command: Command; confirm?: string; stay?: boolean };
type Branch = { label: string; icon: string; rows: (status: Topic) => Row[] };
type Row = Leaf | Branch;
type Theme = Gary.Theme;
type MenuView =
  | { readonly _tag: "Browse" }
  | { readonly _tag: "Confirm"; readonly leaf: Leaf; readonly prompt: string; confirm: boolean };

const width = 280;
const rowHeight = 32;
const idle: Topic = { recording: false, awake: false };

const screenshot: Branch = {
  label: "Screenshot",
  icon: "\u{F0E51}",
  rows: () => [
    { label: "Region or Window", icon: "\u{F0489}", command: "screenshot-region" },
    { label: "Display", icon: "\u{F0379}", command: "screenshot-display" },
  ],
};

const record: Branch = {
  label: "Record",
  icon: "\u{F0EC3}",
  rows: () => [
    { label: "Region or Window", icon: "\u{F0489}", command: "record-region" },
    { label: "Display", icon: "\u{F0379}", command: "record-display" },
    { label: "Display with Audio", icon: "\u{F057E}", command: "record-display-audio" },
  ],
};

const root: Branch = {
  label: "Go",
  icon: "",
  rows: () => [
    {
      label: "Capture",
      icon: "\u{F0100}",
      rows: (status) => [
        screenshot,
        status.recording ? { label: "Stop Recording", icon: "\u{F0667}", command: "record-stop" } : record,
        { label: "Text", icon: "\u{F113D}", command: "text" },
        { label: "QR Code", icon: "\u{F0433}", command: "qr" },
        { label: "Color", icon: "\u{F020A}", command: "color" },
      ],
    },
    {
      label: "Style",
      icon: "\u{F03D8}",
      rows: () => [
        { label: "Theme", icon: "\u{F08B5}", command: "theme" },
        { label: "Next Background", icon: "\u{F02E9}", command: "background-next", stay: true },
        { label: "Previous Background", icon: "\u{F02F9}", command: "background-previous", stay: true },
      ],
    },
    {
      label: "Toggle",
      icon: "\u{F0521}",
      rows: (status) => [
        status.awake
          ? { label: "Allow Sleep", icon: "\u{F0176}", command: "awake" }
          : { label: "Stay Awake", icon: "\u{F06CA}", command: "awake" },
      ],
    },
    {
      label: "System",
      icon: "\u{F0425}",
      rows: () => [
        { label: "Lock", icon: "\u{F033E}", command: "lock" },
        { label: "Sleep", icon: "\u{F0904}", command: "sleep" },
        { label: "Log Out", icon: "\u{F0343}", command: "log-out", confirm: "Log out now?" },
        { label: "Restart", icon: "\u{F0709}", command: "restart", confirm: "Restart this Mac?" },
        { label: "Shut Down", icon: "\u{F0425}", command: "shut-down", confirm: "Shut down this Mac?" },
      ],
    },
  ],
};

const trail: { branch: Branch; at: number }[] = [{ branch: root, at: 0 }];
let view: MenuView = { _tag: "Browse" };

const hideMenu = host.hide().pipe(Effect.catchTag("HostError", (error) => host.log(`hide failed: ${error.message}`)));

function level() {
  return trail[trail.length - 1];
}

function rows(state: Gary.State) {
  return level().branch.rows(state["sndrgrdn.menu"] ?? idle);
}

function clamp(index: number, count: number) {
  return count <= 0 ? 0 : Math.max(0, Math.min(index, count - 1));
}

function parseRowIndex(raw: string, count: number) {
  if (!/^\d+$/.test(raw)) return null;
  const index = Number(raw);
  return index >= 0 && index < count ? index : null;
}

function move(count: number, step: number) {
  if (count <= 0) return;
  level().at = (clamp(level().at, count) + step + count) % count;
}

function back() {
  if (trail.length > 1) trail.pop();
}

function run(leaf: Leaf) {
  view = { _tag: "Browse" };
  return host.call("run", leaf.command).pipe(
    Effect.andThen(leaf.stay ? Effect.void : host.hide()),
    Effect.catchTag("HostError", (error) => host.log(`${leaf.command} failed: ${error.message}`)),
  );
}

function activate(row: Row | undefined) {
  if (!row) return;
  if ("rows" in row) trail.push({ branch: row, at: 0 });
  else if (row.confirm) view = { _tag: "Confirm", leaf: row, prompt: row.confirm, confirm: true };
  else return run(row);
}

function answer(confirm: boolean) {
  if (view._tag !== "Confirm") return;
  const leaf = view.leaf;
  view = { _tag: "Browse" };
  if (confirm) return run(leaf);
}

function Item({ row, index, chosen, theme }: { row: Row; index: number; chosen: boolean; theme: Theme }) {
  const { radius, spacing } = theme;
  return (
    <row
      key={row.label}
      height={rowHeight}
      padding={[0, spacing.item]}
      radius={Math.max(0, radius.surface - spacing.item)}
      style={chosen ? "highlight" : undefined}
      action={`row:${index}`}
      hoverAction={`hover:${index}`}
    >
      <text font="icon" fontSize={15} width={20} align="center" y={0.5} color={chosen ? "accent" : "foreground"}>{row.icon}</text>
      <text color={chosen ? "accent" : "foreground"}>{row.label}</text>
      <spacer />
      {"rows" in row && <text font="icon" fontSize={18} width={8} align="center" style="dim">{"\u{F0142}"}</text>}
    </row>
  );
}

function Choice({ label, action, chosen, destructive, width, radius }: { label: string; action: string; chosen: boolean; destructive: boolean; width: number; radius: number }) {
  const color = destructive ? "bad" : "accent";
  const idleBorder = destructive ? "alpha(bad, 0.56)" : "alpha(foreground, 0.4)";
  return (
    <row
      key={action}
      width={width}
      height={rowHeight}
      radius={radius}
      align="center"
      border={{ color: chosen ? color : idleBorder }}
      background={chosen ? (destructive ? "alpha(bad, 0.22)" : "hover") : undefined}
      action={action}
      hoverAction={`hover:${action}`}
    >
      <text color={chosen ? color : "foreground"}>{label}</text>
    </row>
  );
}

function body(state: Gary.State): Gary.Node {
  const { spacing, radius } = state.theme;
  if (view._tag === "Confirm") {
    const choice = (width - 5 * spacing.item) / 2;
    return (
      <column key="confirm" gap={spacing.item} padding={[0, spacing.item, spacing.item, spacing.item]}>
        <text key="message" height={rowHeight}>{view.prompt}</text>
        <row key="choices">
          <Choice label="Cancel" action="cancel" chosen={!view.confirm} destructive={false} width={choice} radius={radius.control} />
          <Choice label={view.leaf.label} action="confirm" chosen={view.confirm} destructive width={choice} radius={radius.control} />
        </row>
      </column>
    );
  }
  const list = rows(state);
  const at = clamp(level().at, list.length);
  return (
    <column key={`rows:${trail.length}`} gap={0}>
      {list.map((row, index) => <Item row={row} index={index} chosen={index === at} theme={state.theme} />)}
    </column>
  );
}

export default {
  surface: { anchors: { top: true, bottom: true, left: true, right: true }, exclusionMode: "ignore", background: "backdrop" },

  render(state) {
    const title = view._tag === "Confirm" ? view.leaf.label : level().branch.label;
    const { spacing } = state.theme;
    const screen = { width: state.display?.width ?? 1728, height: state.display?.height ?? 1117 };
    return (
      <stack key="backdrop" width={screen.width} height={screen.height}>
        <row key="scrim" width={screen.width} height={screen.height} background="scrim" action="close" />
        <column key="menu" x={(screen.width - width) / 2} y={4 * Math.round(screen.height / 16)} width={width} padding={spacing.item} style="picker">
          <row key="header" height={rowHeight} padding={[0, spacing.item]}>
            {(trail.length > 1 || view._tag === "Confirm") && <text key="back" font="icon" fontSize={21} width={12} align="center" y={0.5} style="dim" action="back">{"\u{F0141}"}</text>}
            <text key="title" style="dim" fontSize={15}>{`${title}…`}</text>
          </row>
          <row key="divider" height={0}>
            <row key="line" height={1} width={width - 2 * spacing.item} background="border" />
          </row>
          {body(state)}
        </column>
      </stack>
    );
  },

  onKey(key, state) {
    if (view._tag === "Confirm") {
      if (key === "left" || key === "right" || key === "tab" || key === "shift+tab") view.confirm = !view.confirm;
      else if (key === "enter") return answer(view.confirm) ?? true;
      else if (key === "escape" || key === "backspace") view = { _tag: "Browse" };
      else return false;
      return true;
    }
    const list = rows(state);
    if (key === "down" || key === "tab") move(list.length, 1);
    else if (key === "up" || key === "shift+tab") move(list.length, -1);
    else if (key === "home") level().at = 0;
    else if (key === "end") level().at = Math.max(0, list.length - 1);
    else if (key === "enter" || key === "right") return activate(list[clamp(level().at, list.length)]) ?? true;
    else if (key === "left" || key === "backspace") back();
    else return false;
    return true;
  },

  onAction(action, payload, state) {
    if (action === "close") return hideMenu;
    if (action.startsWith("hover:") && payload === true) {
      const target = action.slice("hover:".length);
      if (view._tag === "Confirm") {
        if (target === "confirm" || target === "cancel") view.confirm = target === "confirm";
      } else {
        const index = parseRowIndex(target, rows(state).length);
        if (index !== null) level().at = index;
      }
      return;
    }
    if (action === "back") {
      if (view._tag === "Confirm") view = { _tag: "Browse" };
      else back();
    } else if (action === "confirm" || action === "cancel") {
      return answer(action === "confirm");
    } else if (action.startsWith("row:") && view._tag === "Browse") {
      const list = rows(state);
      const index = parseRowIndex(action.slice("row:".length), list.length);
      if (index === null) return;
      level().at = index;
      return activate(list[index]);
    }
  },
} satisfies Gary.Menu;
