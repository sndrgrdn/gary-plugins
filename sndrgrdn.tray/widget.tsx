import { Duration, Effect, Fiber, Schema, host, settings } from "gary:effect";

type Drawer =
  | { readonly _tag: "Closed" }
  | { readonly _tag: "Open"; readonly collapse: Fiber.Fiber<unknown, unknown> | null };

const slot = 28;
const inkHeight = 12;
const rightActionPrefix = "right:";
const hidden = Schema.decodeUnknownSync(Schema.Array(Schema.String))(settings.hide ?? ["com.apple."]);
const collapseAfter = Duration.seconds(
  Schema.decodeUnknownSync(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)))(settings.collapseAfter ?? 5),
);

let tray: Gary.Tray | null = null;
let drawer: Drawer = { _tag: "Closed" };

function TrayItem({ item }: { item: Gary.TrayItem }) {
  const tooltip = item.description ?? item.title ?? item.name;
  const actions = { action: item.id, rightAction: `${rightActionPrefix}${item.id}`, tooltip };
  if (!item.icon) return <text key={item.id} {...actions} color="foreground">{item.title ?? item.name}</text>;
  const scale = item.height > 0 ? Math.min(1, inkHeight / item.height) : 1;
  const width = item.width * scale;
  const height = item.height * scale;
  const slots = Math.max(1, Math.ceil(width / slot));
  return (
    <row key={item.id} {...actions} width={slot * slots} height={slot} align="center">
      <image path={item.icon} width={width} height={height} color="foreground" />
    </row>
  );
}

const closeDrawer = Effect.gen(function* () {
  const previous = drawer._tag === "Open" ? drawer.collapse : null;
  drawer = { _tag: "Closed" };
  if (previous) yield* Fiber.interrupt(previous);
});

const openDrawer = Effect.gen(function* () {
  const previous = drawer._tag === "Open" ? drawer.collapse : null;
  const self = yield* Effect.fiber;
  drawer = { _tag: "Open", collapse: self };
  if (previous) yield* Fiber.interrupt(previous);
  yield* Effect.sleep(collapseAfter);
  if (drawer._tag === "Open" && drawer.collapse === self) {
    drawer = { _tag: "Closed" };
  }
});

export default {
  onTopic({ topic, value }) {
    if (topic !== "tray") return;
    tray = { ...value, items: value.items.filter((item) => !hidden.some((prefix) => item.id.startsWith(prefix))) };
  },

  render() {
    if (tray && !tray.available) return <text font="icon" color="bad" tooltip={tray.reason}>{"\u{F002A}"}</text>;
    const items = tray?.items ?? [];
    if (items.length === 0) return <row />;
    const open = drawer._tag === "Open";
    return (
      <row animation="smooth" duration={0.3} gap={0}>
        <text key="drawer" action="toggle" tooltip={open ? "Hide tray" : "Show tray"} fontSize={13} width={slot} height={slot} align="center" style="dim" hovered={{ color: "foreground" }}>{open ? "\u{F054}" : "\u{F053}"}</text>
        {open && items.map((item) => <TrayItem item={item} />)}
      </row>
    );
  },

  onAction(action) {
    if (action === "toggle") return drawer._tag === "Open" ? closeDrawer : openDrawer;
    const right = action.startsWith(rightActionPrefix);
    const id = right ? action.slice(rightActionPrefix.length) : action;
    return host.tray.press(id, { button: right ? "right" : "left" }).pipe(
      Effect.catchTag("HostError", (error) => host.log(`press failed: ${error.message}`)),
      Effect.andThen(Effect.suspend(() => (drawer._tag === "Open" ? openDrawer : Effect.void))),
    );
  },

  methods: {
    state: () => tray,
  },
} satisfies Gary.BarWidget;
