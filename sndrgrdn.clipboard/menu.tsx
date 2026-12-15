import { Effect, host } from "gary:effect";
import type { Entry } from "./topic";

type Theme = Gary.Theme;
type RowItem = { entry: Entry; preview: string };

const width = 440;
const rowHeight = 32;
const visibleRows = 9;
const previewLength = 500;

let items: readonly RowItem[] = [];
let selected = 0;

function summarize(entry: Entry): string {
  if ("image" in entry) return "";
  const raw =
    "text" in entry
      ? entry.text.trimStart().slice(0, 4 * previewLength)
      : entry.files.map((path) => path.slice(path.lastIndexOf("/") + 1)).join(", ");
  return raw.replace(/\s+/g, " ").trim().slice(0, previewLength);
}

function formatAge(copied: number, now: number): string {
  const minutes = Math.floor((now - copied) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

function rowRadius({ radius, spacing }: Theme): number {
  return Math.max(0, radius.surface - spacing.item);
}

function clampSelection(index: number, count: number): number {
  return Math.max(0, Math.min(index, count - 1));
}

function parseIndex(raw: string | undefined, count: number): number | null {
  if (!raw) return null;
  const index = Number(raw);
  return Number.isInteger(index) && index >= 0 && index < count ? index : null;
}

const paste = Effect.fn("ClipboardMenu.paste")(function* (index: number) {
  const item = items[index];
  if (!item) return;
  yield* host.call("paste", String(item.entry.copied));
  yield* host.hide();
}, Effect.catchTag("HostError", () => host.hide()));

const remove = Effect.fn("ClipboardMenu.remove")(function* (index: number) {
  const item = items[index];
  if (!item) return;
  yield* host.call("remove", String(item.entry.copied));
}, Effect.catchTag("HostError", (error) => host.log(`remove failed: ${error.message}`)));

function Preview({ item, chosen, theme }: { item: RowItem; chosen: boolean; theme: Theme }) {
  if ("image" in item.entry) {
    return <image key="image" path={item.entry.image} width={48} height={24} fit="fill" radius={rowRadius(theme)} clip />;
  }
  return (
    <row key="text">
      {"files" in item.entry && (
        <text key="icon" font="icon" fontSize={15} y={0.5} color={chosen ? "accent" : "dim"}>
          {"\u{F0224}"}
        </text>
      )}
      <text key="text" lines={1} color={chosen ? "accent" : "foreground"}>
        {item.preview}
      </text>
    </row>
  );
}

function EntryRow({
  item,
  index,
  chosen,
  now,
  theme,
}: {
  item: RowItem;
  index: number;
  chosen: boolean;
  now: number;
  theme: Theme;
}) {
  return (
    <row
      key={String(item.entry.copied)}
      height={rowHeight}
      padding={[0, theme.spacing.item]}
      radius={rowRadius(theme)}
      style={chosen ? "highlight" : undefined}
      action={`paste:${index}`}
      rightAction={`remove:${index}`}
      hoverAction={`hover:${index}`}
    >
      <Preview item={item} chosen={chosen} theme={theme} />
      <spacer key="gap" />
      <text key="age" style="dim">
        {formatAge(item.entry.copied, now)}
      </text>
    </row>
  );
}

export default {
  surface: { anchors: { top: true, bottom: true, left: true, right: true }, exclusionMode: "ignore", background: "backdrop" },

  onTopic({ topic, value }) {
    if (topic !== "sndrgrdn.clipboard") return;
    items = value.map((entry) => ({ entry, preview: summarize(entry) }));
    selected = clampSelection(selected, items.length);
  },

  render(state) {
    const { spacing } = state.theme;
    const screen = { width: state.display?.width ?? 1728, height: state.display?.height ?? 1117 };
    const listHeight = Math.min(Math.max(items.length, 1), visibleRows) * rowHeight;
    const height = 3 * spacing.item + rowHeight + listHeight;
    const now = Date.now();
    const current = items[selected];
    return (
      <stack key="backdrop" width={screen.width} height={screen.height}>
        <row key="scrim" width={screen.width} height={screen.height} background="scrim" action="close" />
        <column
          key="card"
          x={(screen.width - width) / 2}
          y={4 * Math.round((screen.height - height) / 8)}
          width={width}
          height={height}
          gap={0}
          padding={spacing.item}
          style="picker"
        >
          <row key="header" height={rowHeight} padding={[0, spacing.item]}>
            <text key="title" style="dim" fontSize={15}>
              Clipboard
            </text>
            <spacer key="gap" />
            <text key="hotkey" style="dim">
              ⌘⇧V
            </text>
          </row>
          <row key="divider" height={0}>
            <row key="line" height={1} width={width - 2 * spacing.item} background="border" />
          </row>
          <column key="list" height={listHeight + spacing.item} padding={[spacing.item, 0, 0, 0]}>
            {items.length ? (
              <scroll key="entries" height={listHeight} reveal={current ? String(current.entry.copied) : undefined}>
                <column key="rows" gap={0}>
                  {items.map((item, index) => (
                    <EntryRow item={item} index={index} chosen={index === selected} now={now} theme={state.theme} />
                  ))}
                </column>
              </scroll>
            ) : (
              <text key="empty" style="dim" height={rowHeight} padding={[0, spacing.item]}>
                Nothing copied yet
              </text>
            )}
          </column>
        </column>
      </stack>
    );
  },

  onKey(key) {
    if (key === "up") selected = clampSelection(selected - 1, items.length);
    else if (key === "down") selected = clampSelection(selected + 1, items.length);
    else if (key === "enter") return paste(selected);
    else if (key === "backspace" || key === "delete") return remove(selected);
    else return false;
    return true;
  },

  onAction(action, payload) {
    const [verb, rawIndex] = action.split(":");
    if (verb === "close") return Effect.ignore(host.hide());
    const index = parseIndex(rawIndex, items.length);
    if (index === null) return;
    if (verb === "hover" && payload === true) selected = index;
    else if (verb === "paste") return paste(index);
    else if (verb === "remove") return remove(index);
  },
} satisfies Gary.Menu;
