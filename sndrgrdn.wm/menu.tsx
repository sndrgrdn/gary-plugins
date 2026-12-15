import { Effect, host } from "gary:effect";
import { readableLayout } from "./format";
import { ControlsTab, Divider, ShortcutsTab, Switch, rowHeight } from "./tabs";

type Tab = "controls" | "shortcuts";
type View =
  | { readonly _tag: "Controls" }
  | { readonly _tag: "Shortcuts"; readonly query: string; readonly modeFilter: string };
type ActionSpec = [disposition: "hide" | "stay", kind: string, ...args: string[]];

const width = 352;

const staticActions = new Map<string, ActionSpec>([
  ["toggle-enable", ["stay", "wm", "enable", "toggle"]],
  ["layout-tiles", ["hide", "wm", "layout", "tiles"]],
  ["layout-accordion", ["hide", "wm", "layout", "accordion"]],
  ["layout-float", ["hide", "wm", "layout", "floating", "tiling"]],
  ["layout-fullscreen", ["hide", "wm", "fullscreen"]],
  ["orient-horizontal", ["hide", "wm", "layout", "horizontal"]],
  ["orient-vertical", ["hide", "wm", "layout", "vertical"]],
  ["orient-auto", ["hide", "wm", "layout", "auto"]],
  ["balance", ["hide", "wm", "balance-sizes"]],
  ["flatten", ["hide", "wm", "flatten-workspace-tree"]],
  ["retile", ["hide", "wm", "retile"]],
  ["clear-min", ["hide", "wm", "clear-minimum-sizes"]],
  ["reload", ["stay", "wm", "reload-config"]],
  ["open-config", ["hide", "open-config"]],
  ["open-log", ["hide", "open-log"]],
  ["quit", ["hide", "quit"]],
]);

let view: View = { _tag: "Controls" };

function callRun(...[disposition, kind, ...args]: ActionSpec) {
  return host.call("run", disposition, kind, ...args).pipe(
    Effect.catchTag("HostError", (error) => host.log(`${kind} failed: ${error.message}`)),
  );
}

function Banner({
  wrapKey,
  bannerKey,
  textKey,
  color,
  background,
  text,
  innerWidth,
  contentWidth,
  theme,
}: {
  wrapKey: string;
  bannerKey: string;
  textKey: string;
  color: Gary.Color;
  background: Gary.Paint;
  text: string;
  innerWidth: number;
  contentWidth: number;
  theme: Gary.Theme;
}) {
  const { spacing, radius } = theme;
  return (
    <row key={wrapKey} width={innerWidth} padding={[0, spacing.item]}>
      <row
        key={bannerKey}
        width={contentWidth}
        padding={[6, spacing.item]}
        radius={radius.control}
        background={background}
      >
        <text key={textKey} fontSize={11} color={color} width={contentWidth - 2 * spacing.item} lines={2} truncate="tail">
          {text}
        </text>
      </row>
    </row>
  );
}

function TabButton({
  id,
  label,
  active,
  tabWidth,
  tabRadius,
}: {
  id: Tab;
  label: string;
  active: boolean;
  tabWidth: number;
  tabRadius: number;
}) {
  return (
    <row
      key={`tab-${id}`}
      width={tabWidth}
      height={rowHeight - 4}
      align="center"
      radius={tabRadius}
      background={active ? "selected" : undefined}
      hovered={active ? undefined : { background: "hover" }}
      action={`tab:${id}`}
    >
      <text fontSize={12} font={active ? "strong" : undefined} color={active ? "foreground" : "dim"}>
        {label}
      </text>
    </row>
  );
}

export default {
  surface: { attach: true, anchors: { top: true, left: true }, margins: { top: 4, left: 4 } },

  effect: host.call("refreshInfo").pipe(Effect.ignore),

  onKey(key) {
    if (key === "tab") {
      view = view._tag === "Controls" ? { _tag: "Shortcuts", query: "", modeFilter: "all" } : { _tag: "Controls" };
      return true;
    }
    return false;
  },

  render(state) {
    const topic = state["sndrgrdn.wm"];
    const { theme } = state;
    const { spacing, radius } = theme;
    const innerWidth = width - 2 * spacing.item;
    const contentWidth = width - 4 * spacing.item;
    const running = (topic?.displays.length ?? 0) > 0;
    const enabled = topic?.enabled ?? true;
    const mode = topic?.mode ?? "main";
    const fw = topic?.focusedWindow ?? null;

    const subtitle = !running
      ? "NOT RUNNING"
      : !enabled
        ? "DISABLED"
        : mode !== "main"
          ? `MODE: ${mode.toUpperCase()}`
          : fw
            ? `${fw.app || "Window"} · ${readableLayout(fw)}`
            : "RUNNING";
    const subtitleColor = !running || !enabled ? "dim" : mode !== "main" ? "accent" : "dim";

    const bindingCount = (topic?.modes ?? []).reduce((sum, m) => sum + m.bindings.length, 0);
    const errorText = topic?.lastError ?? topic?.configError ?? null;
    const warnings = topic?.warnings ?? [];
    const warningText =
      !errorText && warnings.length > 0
        ? warnings[0] + (warnings.length > 1 ? ` (+${warnings.length - 1} more)` : "")
        : null;

    const labelWidth = contentWidth - 28 - 36 - 2 * spacing.item;
    const tabWidth = (contentWidth - 6) / 2;
    const tabRadius = Math.max(0, radius.control - 2);

    return (
      <column width={width} padding={spacing.item} gap={spacing.item}>
        <row key="hero" width={innerWidth} height={rowHeight + 2 * spacing.item} padding={[0, spacing.item]} gap={spacing.item}>
          <text
            key="icon"
            font="icon"
            fontSize={22}
            width={28}
            align="center"
            y={0.5}
            color="foreground"
            opacity={running && enabled ? 1 : 0.5}
          >
            {"\u{F0489}"}
          </text>
          <column key="labels" gap={0} width={labelWidth}>
            <text key="title" style="title">Gary WM</text>
            <text key="subtitle" fontSize={11} color={subtitleColor} width={labelWidth} lines={1} truncate="tail">
              {subtitle}
            </text>
          </column>
          <Switch
            on={running && enabled}
            action="toggle-enable"
            tooltip={enabled ? "Disable window management" : "Enable window management"}
          />
        </row>

        {errorText ? (
          <Banner
            wrapKey="error-wrap"
            bannerKey="error-banner"
            textKey="err"
            color="bad"
            background="alpha(bad, 0.14)"
            text={errorText}
            innerWidth={innerWidth}
            contentWidth={contentWidth}
            theme={theme}
          />
        ) : warningText ? (
          <Banner
            wrapKey="warn-wrap"
            bannerKey="warn-banner"
            textKey="warn"
            color="accent"
            background="alpha(accent, 0.12)"
            text={warningText}
            innerWidth={innerWidth}
            contentWidth={contentWidth}
            theme={theme}
          />
        ) : null}

        <row key="tabs-wrap" width={innerWidth} padding={[0, spacing.item]}>
          <row
            key="tabs"
            width={contentWidth}
            height={rowHeight}
            padding={2}
            gap={2}
            radius={radius.control}
            background="control"
          >
            <TabButton id="controls" label="Controls" active={view._tag === "Controls"} tabWidth={tabWidth} tabRadius={tabRadius} />
            <TabButton
              id="shortcuts"
              label={bindingCount > 0 ? `Shortcuts (${bindingCount})` : "Shortcuts"}
              active={view._tag === "Shortcuts"}
              tabWidth={tabWidth}
              tabRadius={tabRadius}
            />
          </row>
        </row>

        <Divider name="div-hero" innerWidth={innerWidth} />

        {view._tag === "Controls" ? (
          <ControlsTab topic={topic} innerWidth={innerWidth} contentWidth={contentWidth} theme={theme} />
        ) : (
          <ShortcutsTab
            topic={topic}
            running={running}
            query={view.query}
            modeFilter={view.modeFilter}
            innerWidth={innerWidth}
            contentWidth={contentWidth}
            theme={theme}
          />
        )}
      </column>
    );
  },

  onAction(action, payload, state) {
    if (action === "filter" && typeof payload === "string" && view._tag === "Shortcuts") {
      view = { ...view, query: payload };
      return;
    }
    if (action === "clear-filter" && view._tag === "Shortcuts") {
      view = { ...view, query: "" };
      return;
    }
    if (action === "tab:controls") {
      view = { _tag: "Controls" };
      return;
    }
    if (action === "tab:shortcuts") {
      if (view._tag !== "Shortcuts") view = { _tag: "Shortcuts", query: "", modeFilter: "all" };
      return;
    }
    if (action.startsWith("mode-filter:") && view._tag === "Shortcuts") {
      view = { ...view, modeFilter: action.slice("mode-filter:".length) };
      return;
    }
    if (action.startsWith("mode:")) {
      return callRun("stay", "wm", "mode", action.slice("mode:".length));
    }
    if (action.startsWith("theme:")) {
      return callRun("stay", "wm", "theme", action.slice("theme:".length));
    }
    if (action.startsWith("binding:")) {
      const parts = action.split(":");
      const mi = Number(parts[1]);
      const bi = Number(parts[2]);
      const binding = state["sndrgrdn.wm"]?.modes[mi]?.bindings[bi];
      if (!binding || binding.commands.length === 0) return;
      return callRun("hide", "wm-batch", binding.commands.join("\n"));
    }
    const spec = staticActions.get(action);
    if (spec) {
      return callRun(...spec);
    }
  },
} satisfies Gary.Menu;
