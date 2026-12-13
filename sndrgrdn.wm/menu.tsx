import { Effect, host } from "gary:effect";

const width = 220;
const rowHeight = 28;

type Action = { id: string; label: string; argv: string[] };

const layouts: Action[] = [
  { id: "layout-tiles", label: "Tiles", argv: ["gary-wm", "layout", "tiles"] },
  { id: "layout-accordion", label: "Accordion", argv: ["gary-wm", "layout", "accordion"] },
  { id: "layout-float", label: "Float", argv: ["gary-wm", "layout", "floating", "tiling"] },
];

const commands: Action[] = [
  { id: "balance", label: "Balance Sizes", argv: ["gary-wm", "balance-sizes"] },
  { id: "flatten", label: "Flatten Tree", argv: ["gary-wm", "flatten-workspace-tree"] },
  { id: "retile", label: "Re-tile", argv: ["gary-wm", "retile"] },
  { id: "clear-min", label: "Clear Minimum Sizes", argv: ["gary-wm", "clear-minimum-sizes"] },
];

const controls: Action[] = [
  { id: "reload", label: "Reload Config", argv: ["gary-wm", "reload-config"] },
  { id: "toggle-enable", label: "Enable / Disable", argv: ["gary-wm", "enable", "toggle"] },
  { id: "quit", label: "Quit Gary WM", argv: ["/usr/bin/osascript", "-e", 'tell application id "com.sndrgrdn.gary-wm" to quit'] },
];

const allActions = new Map<string, string[]>([
  ...layouts.map((item): [string, string[]] => [item.id, item.argv]),
  ...commands.map((item): [string, string[]] => [item.id, item.argv]),
  ...controls.map((item): [string, string[]] => [item.id, item.argv]),
  ["mode-main", ["gary-wm", "mode", "main"]],
]);

function Divider({ name, spacing }: { name: string; spacing: Gary.Theme["spacing"] }) {
  return (
    <row key={name} height={1} padding={[0, spacing.item]}>
      <row key="line" height={1} width={width - 4 * spacing.item} background="border" />
    </row>
  );
}

function MenuRow({ item }: { item: Action }) {
  return (
    <button
      key={item.id}
      action={item.id}
      height={rowHeight}
      padding={[0, 8]}
      radius={6}
      hovered={{ background: "highlight" }}
    >
      <text color="foreground">{item.label}</text>
      <spacer />
    </button>
  );
}

export default {
  surface: { attach: true, anchors: { top: true, left: true }, margins: { top: 4, left: 4 } },

  render(state) {
    const topic = state["sndrgrdn.wm"];
    const { spacing } = state.theme;
    const running = (topic?.displays.length ?? 0) > 0;
    const mode = topic?.mode ?? "main";
    const status = !running ? "NOT RUNNING" : mode === "main" ? "RUNNING" : `MODE: ${mode.toUpperCase()}`;

    return (
      <column width={width} padding={spacing.item} gap={spacing.item}>
        <row key="header" padding={[2, spacing.item]}>
          <text key="title" style="title">Gary WM</text>
          <spacer />
          <text key="status" fontSize={11} color={mode !== "main" ? "accent" : "dim"}>{status}</text>
        </row>
        {mode !== "main" ? (
          <MenuRow item={{ id: "mode-main", label: "Return to Main Mode", argv: ["gary-wm", "mode", "main"] }} />
        ) : null}
        <row key="layouts" gap={4} padding={[0, 4]}>
          {layouts.map((item) => (
            <button
              key={item.id}
              action={item.id}
              style="button"
              hover="button-hover"
              width={(width - 2 * spacing.item - 16) / 3}
              align="center"
            >
              <text color="foreground" fontSize={12}>{item.label}</text>
            </button>
          ))}
        </row>
        <Divider name="div-1" spacing={spacing} />
        <column key="commands" gap={2}>
          {commands.map((item) => <MenuRow item={item} />)}
        </column>
        <Divider name="div-2" spacing={spacing} />
        <column key="controls" gap={2}>
          {controls.map((item) => <MenuRow item={item} />)}
        </column>
      </column>
    );
  },

  onAction(action) {
    const argv = allActions.get(action);
    if (!argv) return;
    return host.hide().pipe(
      Effect.andThen(host.exec(argv)),
      Effect.catch((error) => host.log(`${action} failed: ${error.message}`)),
    );
  },
} satisfies Gary.Menu;
