import { chunk, formatPath, formatShortcut, matchesQuery, readableLayout } from "./format";
import type { Binding, ModeBindings, Settings, Topic } from "./topic";

type Spacing = Gary.Theme["spacing"];

export const rowHeight = 32;
const headerHeight = 24;
const controlHeight = 28;
const visibleRows = 9;

function rowRadius({ radius, spacing }: Gary.Theme) {
  return Math.max(0, radius.surface - spacing.item);
}

export function Divider({ name, innerWidth }: { name: string; innerWidth: number }) {
  return (
    <row key={name} height={0}>
      <row key="line" height={1} width={innerWidth} background="border" />
    </row>
  );
}

function Header({
  title,
  detail,
  innerWidth,
  spacing,
}: {
  title: string;
  detail?: string;
  innerWidth: number;
  spacing: Spacing;
}) {
  return (
    <row key={`hdr-${title}`} height={headerHeight} padding={[0, spacing.item]} width={innerWidth}>
      <text key="title" fontSize={11} font="strong" color="dim">{title.toUpperCase()}</text>
      <spacer key="gap" />
      {detail ? <text key="detail" fontSize={11} font="strong" color="dim">{detail}</text> : null}
    </row>
  );
}

export function Switch({ on, action, tooltip }: { on: boolean; action: string; tooltip: string }) {
  return (
    <row
      key="switch"
      width={36}
      height={20}
      radius={10}
      padding={2}
      background={on ? "selected" : "control"}
      border={{ color: on ? "selected" : "alpha(foreground, 0.4)" }}
      action={action}
      tooltip={tooltip}
      animation="smooth"
    >
      <row key="knob" width={16} height={16} radius={8} background={on ? "foreground" : "dim"} x={on ? 16 : 0} />
    </row>
  );
}

function Pill({
  id,
  label,
  action,
  active,
  cellWidth,
  theme,
}: {
  id: string;
  label: string;
  action: string;
  active: boolean;
  cellWidth: number;
  theme: Gary.Theme;
}) {
  return (
    <row
      key={id}
      width={cellWidth}
      height={controlHeight}
      padding={[0, 6]}
      align="center"
      radius={theme.radius.control}
      background={active ? "selected" : "control"}
      hovered={active ? undefined : { background: "hover" }}
      action={action}
    >
      <text
        key="label"
        fontSize={12}
        font={active ? "strong" : undefined}
        color={active ? "foreground" : "secondary"}
        lines={1}
        truncate="tail"
      >
        {label}
      </text>
    </row>
  );
}

function ActionRow({
  id,
  label,
  hint,
  innerWidth,
  theme,
}: {
  id: string;
  label: string;
  hint?: string;
  innerWidth: number;
  theme: Gary.Theme;
}) {
  return (
    <row
      key={id}
      width={innerWidth}
      height={rowHeight}
      padding={[0, theme.spacing.item]}
      gap={theme.spacing.item}
      radius={rowRadius(theme)}
      hovered={{ background: "hover" }}
      action={id}
    >
      <text key="label" color="foreground" lines={1}>{label}</text>
      <spacer key="gap" />
      {hint ? <text key="hint" fontSize={11} color="dim" lines={1} truncate="head">{hint}</text> : null}
    </row>
  );
}

function Detail({ label, value, cellWidth }: { label: string; value: string; cellWidth: number }) {
  return (
    <row key={label} width={cellWidth} height={rowHeight}>
      <column key="text" gap={0}>
        <text key="label" fontSize={11} color="dim" lines={1}>{label}</text>
        <text key="value" color="foreground" height={18} lines={1} truncate="tail">{value}</text>
      </column>
    </row>
  );
}

export function ControlsTab({
  topic,
  innerWidth,
  contentWidth,
  theme,
}: {
  topic: Topic | undefined;
  innerWidth: number;
  contentWidth: number;
  theme: Gary.Theme;
}) {
  const { spacing } = theme;
  const fw = topic?.focusedWindow ?? null;
  const layout = fw?.layout ?? "";
  const isTiled = fw !== null && !fw.floating && !fw.fullscreen;
  const isTiles = isTiled && layout.endsWith("_tiles");
  const isAccordion = isTiled && layout.endsWith("_accordion");
  const isFloat = fw?.floating === true;
  const isFullscreen = fw?.fullscreen === true;
  const isHoriz = isTiled && layout.startsWith("h_");
  const isVert = isTiled && layout.startsWith("v_");

  const cell4 = (contentWidth - 12) / 4;
  const cell3 = (contentWidth - 8) / 3;
  const detailCell = (contentWidth - spacing.item) / 2;

  const modes = topic?.modes ?? [];
  const themes = topic?.themes ?? [];
  const settings: Settings | null = topic?.settings ?? null;
  const currentMode = topic?.mode ?? "main";
  const currentThemeSel = topic?.theme?.selection ?? "auto";
  const detailRows: [string, string][] = settings
    ? [
        ["Workspaces", String(settings.workspaces)],
        ["Default layout", settings.defaultLayout],
        ["Borders", settings.borders ? "On" : "Off"],
        ["Animations", settings.animations ? "On" : "Off"],
        ["Drag placeholders", settings.dragPlaceholders ? "On" : "Off"],
        ["Default tiling", settings.defaultTiling ? "On" : "Off"],
      ]
    : [];

  return (
    <column key="controls-tab" width={innerWidth} gap={spacing.item}>
      <column key="layout-sec" width={innerWidth} gap={0}>
        <Header title="Layout" detail={readableLayout(fw) || undefined} innerWidth={innerWidth} spacing={spacing} />
        <column key="layout-pills" width={innerWidth} padding={[spacing.item / 2, spacing.item, spacing.item / 2, spacing.item]} gap={spacing.item / 2}>
          <row key="layouts" width={contentWidth} gap={4}>
            <Pill id="layout-tiles" label="Tiles" action="layout-tiles" active={isTiles} cellWidth={cell4} theme={theme} />
            <Pill id="layout-accordion" label="Accordion" action="layout-accordion" active={isAccordion} cellWidth={cell4} theme={theme} />
            <Pill id="layout-float" label="Float" action="layout-float" active={isFloat} cellWidth={cell4} theme={theme} />
            <Pill id="layout-fullscreen" label="Full" action="layout-fullscreen" active={isFullscreen} cellWidth={cell4} theme={theme} />
          </row>
          <row key="orient" width={contentWidth} gap={4}>
            <Pill id="orient-horizontal" label="Horizontal" action="orient-horizontal" active={isHoriz} cellWidth={cell3} theme={theme} />
            <Pill id="orient-vertical" label="Vertical" action="orient-vertical" active={isVert} cellWidth={cell3} theme={theme} />
            <Pill id="orient-auto" label="Auto" action="orient-auto" active={false} cellWidth={cell3} theme={theme} />
          </row>
        </column>
      </column>

      {modes.length > 1 || currentMode !== "main" ? (
        <>
          <Divider name="div-modes" innerWidth={innerWidth} />
          <column key="modes-sec" width={innerWidth} gap={0}>
            <Header title="Mode" detail={currentMode.toUpperCase()} innerWidth={innerWidth} spacing={spacing} />
            <column key="mode-pills" width={innerWidth} padding={[spacing.item / 2, spacing.item, spacing.item / 2, spacing.item]} gap={4}>
              {chunk(
                modes.length
                  ? modes
                  : [
                      { name: "main", active: currentMode === "main", bindings: [] },
                      { name: currentMode, active: true, bindings: [] },
                    ],
                3,
              ).map((group, gi) => (
                <row key={`mgrid-${gi}`} width={contentWidth} gap={4}>
                  {group.map((m) => (
                    <Pill
                      id={`mode-${m.name}`}
                      label={m.name}
                      action={`mode:${m.name}`}
                      active={m.active || m.name === currentMode}
                      cellWidth={cell3}
                      theme={theme}
                    />
                  ))}
                </row>
              ))}
            </column>
          </column>
        </>
      ) : null}

      <Divider name="div-ws" innerWidth={innerWidth} />
      <column key="ws-sec" width={innerWidth} gap={0}>
        <Header title="Workspace" innerWidth={innerWidth} spacing={spacing} />
        <ActionRow id="balance" label="Balance Sizes" innerWidth={innerWidth} theme={theme} />
        <ActionRow id="flatten" label="Flatten Tree" innerWidth={innerWidth} theme={theme} />
        <ActionRow id="retile" label="Re-tile" innerWidth={innerWidth} theme={theme} />
        <ActionRow id="clear-min" label="Clear Minimum Sizes" innerWidth={innerWidth} theme={theme} />
      </column>

      {themes.length > 0 ? (
        <>
          <Divider name="div-themes" innerWidth={innerWidth} />
          <column key="theme-sec" width={innerWidth} gap={0}>
            <Header title="Border Theme" detail={currentThemeSel} innerWidth={innerWidth} spacing={spacing} />
            <column key="theme-pills" width={innerWidth} padding={[spacing.item / 2, spacing.item, spacing.item / 2, spacing.item]} gap={4}>
              {chunk(["auto", ...themes], 3).map((group, gi) => (
                <row key={`tgrid-${gi}`} width={contentWidth} gap={4}>
                  {group.map((name) => (
                    <Pill
                      id={`theme-${name}`}
                      label={name === "auto" ? "Auto" : name}
                      action={`theme:${name}`}
                      active={currentThemeSel === name}
                      cellWidth={cell3}
                      theme={theme}
                    />
                  ))}
                </row>
              ))}
            </column>
          </column>
        </>
      ) : null}

      {settings ? (
        <>
          <Divider name="div-settings" innerWidth={innerWidth} />
          <column key="settings-sec" width={innerWidth} gap={0}>
            <Header title="Config" innerWidth={innerWidth} spacing={spacing} />
            <grid key="settings-grid" columns={2} gap={spacing.item} padding={[spacing.item / 2, spacing.item, spacing.item / 2, spacing.item]}>
              {detailRows.map(([label, value]) => (
                <Detail label={label} value={value} cellWidth={detailCell} />
              ))}
            </grid>
          </column>
        </>
      ) : null}

      <Divider name="div-sys" innerWidth={innerWidth} />
      <column key="sys-sec" width={innerWidth} gap={0}>
        <ActionRow id="reload" label="Reload Config" innerWidth={innerWidth} theme={theme} />
        <ActionRow id="open-config" label="Open wm.toml" hint={formatPath(topic?.configPath)} innerWidth={innerWidth} theme={theme} />
        <ActionRow id="open-log" label="Open Log" innerWidth={innerWidth} theme={theme} />
        <ActionRow id="quit" label="Quit Gary WM" innerWidth={innerWidth} theme={theme} />
      </column>
    </column>
  );
}

export function ShortcutsTab({
  topic,
  running,
  query,
  modeFilter,
  innerWidth,
  contentWidth,
  theme,
}: {
  topic: Topic | undefined;
  running: boolean;
  query: string;
  modeFilter: string;
  innerWidth: number;
  contentWidth: number;
  theme: Gary.Theme;
}) {
  const { spacing, radius } = theme;
  const modes = topic?.modes ?? [];
  const effectiveFilter = modeFilter !== "all" && !modes.some((m) => m.name === modeFilter) ? "all" : modeFilter;
  const needle = query.trim().toLowerCase();
  const cell3 = (contentWidth - 8) / 3;
  const rRow = rowRadius(theme);

  const groups: { modeIndex: number; mode: ModeBindings; entries: { bindingIndex: number; binding: Binding }[] }[] = [];
  modes.forEach((m, mi) => {
    if (effectiveFilter !== "all" && m.name !== effectiveFilter) return;
    const entries: { bindingIndex: number; binding: Binding }[] = [];
    m.bindings.forEach((b, bi) => {
      if (matchesQuery(m.name, b, needle)) entries.push({ bindingIndex: bi, binding: b });
    });
    if (entries.length > 0) groups.push({ modeIndex: mi, mode: m, entries });
  });

  const clearReserve = query ? 18 + spacing.item : 0;
  const inputWidth = contentWidth - 2 * spacing.item - 16 - spacing.item - clearReserve;

  return (
    <column key="shortcuts-tab" width={innerWidth} gap={spacing.item}>
      <row key="search-wrap" width={innerWidth} padding={[0, spacing.item]}>
        <row
          key="search-box"
          width={contentWidth}
          height={rowHeight}
          padding={[0, spacing.item]}
          gap={spacing.item}
          radius={radius.control}
          background="control"
        >
          <text key="search-ico" font="icon" fontSize={14} width={16} align="center" color="dim">{"\u{F0349}"}</text>
          <input
            key="query"
            value={query}
            placeholder="Filter shortcuts or commands"
            change="filter"
            fontSize={12}
            width={inputWidth}
            height={20}
          />
          {query ? (
            <row
              key="clear"
              width={18}
              height={18}
              radius={9}
              align="center"
              hovered={{ background: "hover" }}
              action="clear-filter"
            >
              <text fontSize={11} color="dim">×</text>
            </row>
          ) : null}
        </row>
      </row>

      {modes.length > 1 ? (
        <column key="mode-filters" width={innerWidth} padding={[0, spacing.item]} gap={4}>
          {chunk(["all", ...modes.map((m) => m.name)], 3).map((group, gi) => (
            <row key={`mfgrid-${gi}`} width={contentWidth} gap={4}>
              {group.map((name) => (
                <Pill
                  id={`mf-${name}`}
                  label={name === "all" ? "All" : name}
                  action={`mode-filter:${name}`}
                  active={effectiveFilter === name}
                  cellWidth={cell3}
                  theme={theme}
                />
              ))}
            </row>
          ))}
        </column>
      ) : null}

      {!running ? (
        <text key="not-running" color="dim" height={rowHeight} padding={[0, spacing.item]}>
          Gary WM is not running.
        </text>
      ) : topic?.bindingsSupported === false ? (
        <text key="unsupported" fontSize={12} color="dim" width={contentWidth} lines={3} padding={[spacing.item / 2, spacing.item]}>
          Live shortcut listing requires the updated gary-wm binary. Reinstall GaryWM.app and restart it.
        </text>
      ) : groups.length === 0 ? (
        <text key="empty" color="dim" height={rowHeight} padding={[0, spacing.item]}>
          {needle ? `No shortcuts match "${query.trim()}"` : "No shortcuts configured"}
        </text>
      ) : (
        <scroll key="shortcuts-scroll" width={innerWidth} height={visibleRows * rowHeight} gap={0}>
          <column key="shortcuts-list" width={innerWidth} gap={0}>
            {groups.map(({ modeIndex, mode: m, entries }) => (
              <column key={`grp-${m.name}`} width={innerWidth} gap={0}>
                {groups.length > 1 || (modes.length > 1 && effectiveFilter === "all") ? (
                  <Header title={m.name} detail={m.active ? "ACTIVE" : undefined} innerWidth={innerWidth} spacing={spacing} />
                ) : null}
                {entries.map(({ bindingIndex, binding }) => (
                  <row
                    key={`b-${modeIndex}-${bindingIndex}`}
                    width={innerWidth}
                    height={rowHeight}
                    padding={[0, spacing.item]}
                    gap={spacing.item}
                    radius={rRow}
                    hovered={{ background: "hover" }}
                    action={`binding:${modeIndex}:${bindingIndex}`}
                  >
                    <text key="cmd" color="foreground" lines={1} truncate="tail">
                      {binding.commands.join(" ; ")}
                    </text>
                    <spacer key="gap" />
                    <row
                      key="keys"
                      height={20}
                      padding={[0, 6]}
                      radius={4}
                      background="control"
                    >
                      <text key="combo" font="mono" fontSize={11} color="secondary" lines={1}>
                        {formatShortcut(binding.modifiers, binding.key)}
                      </text>
                    </row>
                  </row>
                ))}
              </column>
            ))}
          </column>
        </scroll>
      )}

      <Divider name="div-footer" innerWidth={innerWidth} />
      <ActionRow id="open-config" label="Open wm.toml" hint={formatPath(topic?.configPath)} innerWidth={innerWidth} theme={theme} />
    </column>
  );
}
