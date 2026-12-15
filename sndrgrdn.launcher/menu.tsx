import { Duration, Effect, Option, Schedule, Schema, Stream, fetch, host, settings, topic } from "gary:effect";
import * as Frecency from "./oma-cast/Frecency";
import { parsePanes, scanPanes } from "./panes";
import {
  clampSelected,
  emptyZoneCache,
  evaluateQuery,
  launcherSnapshot,
  rankRows,
  resolveZoneOffsets,
  rowKey,
  type Entry,
  type Row,
  type VisitsMap,
  type ZoneCache,
} from "./search";

type Theme = Gary.Theme;

const Visits = Schema.Record(
  Schema.String,
  Schema.Struct({
    anchor: Schema.Finite,
    openedAt: Schema.Finite,
    searchTerms: Schema.mutable(Schema.Array(Schema.Struct({ term: Schema.String, at: Schema.Finite }))),
  }),
);
const Rates = Schema.Struct({
  base: Schema.String,
  date: Schema.String,
  rates: Schema.Record(Schema.String, Schema.Finite),
});
const RatesJson = Schema.fromJsonString(Rates);
const StoredRates = Schema.Struct({ ...Rates.fields, fetchedAt: Schema.Finite });
const Panes = Schema.Array(Schema.Struct({ id: Schema.NonEmptyString, title: Schema.NonEmptyString }));

const cardWidth = 600;
const rowHeight = 40;
const iconSize = 24;
const headerHeight = 48;
const kept = 150;
const ratesUrl = "https://api.frankfurter.dev/v1/latest";
const ratesMaxAgeMs = Duration.toMillis(Duration.hours(12));
const settingsApp = "/System/Applications/System Settings.app";

const layout = {
  rows:
    typeof settings.rows === "number" && Number.isFinite(settings.rows) && settings.rows >= 1
      ? Math.floor(settings.rows)
      : 9,
  listsEmptyQuery: settings.minimal !== true,
};

let hour12 = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12;
let apps: readonly Entry[] = [];
let panes: readonly Entry[] = [];
let visits: VisitsMap = {};
let rates: Schema.Schema.Type<typeof StoredRates> | null = null;
let zones: ZoneCache = emptyZoneCache;
let query = "";
let rows: readonly Row[] = [];
let selected = 0;

const log = (message: string) => host.log(message).pipe(Effect.ignore);

function readStored<S extends Schema.Top & { readonly DecodingServices: never }>(key: string, schema: S) {
  return host.storage.get(key).pipe(
    Effect.map(Schema.decodeUnknownOption(schema)),
    Effect.catchTag("HostError", (error) =>
      log(`reading stored ${key} failed: ${error.message}`).pipe(Effect.as(Option.none<S["Type"]>())),
    ),
  );
}

function listed() {
  return layout.listsEmptyQuery || query.trim() !== "";
}

function search(): string | null {
  const nowMs = Date.now();
  zones = resolveZoneOffsets(zones, nowMs);
  const { answer, error } = evaluateQuery(query, {
    nowMs,
    localOffset: -new Date(nowMs).getTimezoneOffset(),
    hour12,
    rates,
    zones: zones.offsets,
  });
  rows = rankRows({
    apps,
    panes,
    visits,
    query,
    nowMs,
    listEntries: listed(),
    limit: kept,
    answer,
  });
  selected = clampSelected(selected, rows.length);
  return error;
}

const updateRows = Effect.suspend(() => {
  const error = search();
  return error ? log(error) : Effect.void;
});

const refresh = Effect.gen(function* () {
  const installed = yield* host.apps.installed();
  apps = installed.map(({ name, path, app }) => ({ kind: "app", id: app ?? path, title: name, path }));
  yield* updateRows;
}).pipe(Effect.catchTag("HostError", (error) => log(`listing apps failed: ${error.message}`)));

const refreshPanes = Effect.gen(function* () {
  const scan = yield* host.exec(scanPanes);
  if (scan.status !== 0) {
    return yield* log(`listing settings panes failed with status ${scan.status}: ${scan.stderr}`);
  }
  const scanned = yield* Schema.decodeUnknownEffect(Panes)(parsePanes(scan.stdout));
  panes = scanned.map((pane): Entry => ({ kind: "pane", ...pane }));
  yield* updateRows;
  yield* host.storage.set("panes", [...scanned]);
}).pipe(Effect.catch((error) => log(`listing settings panes failed: ${error.message}`)));

const refreshRates = Effect.gen(function* () {
  if (rates && Date.now() - rates.fetchedAt < ratesMaxAgeMs) return;
  const response = yield* fetch(ratesUrl);
  if (response.status !== 200) {
    return yield* log(`exchange rates request failed with status ${response.status}`);
  }
  const latest = yield* Schema.decodeUnknownEffect(RatesJson)(response.text);
  rates = { ...latest, fetchedAt: Date.now() };
  yield* updateRows;
  yield* host.storage.set("rates", rates);
}).pipe(Effect.catch((error) => log(`exchange rates request failed: ${error.message}`)));

const launch = Effect.fn("Launcher.launch")(
  function* (entry: Entry, term: string) {
    if (entry.kind === "app") {
      yield* host.apps.launch(entry.path);
    } else {
      const { status, stderr } = yield* host.exec(["/usr/bin/open", `x-apple.systempreferences:${entry.id}`]);
      if (status !== 0) {
        return yield* log(`open ${entry.title} failed with status ${status}: ${stderr}`);
      }
    }
    visits = { ...visits, [entry.id]: Frecency.recordVisit(visits[entry.id], Date.now(), term) };
    yield* host.storage.set("visits", visits).pipe(
      Effect.catchTag("HostError", (error) => log(`saving visits failed: ${error.message}`)),
    );
  },
  (effect, entry) => Effect.catchTag(effect, "HostError", (error) => log(`open ${entry.title} failed: ${error.message}`)),
);

const close = host.hide().pipe(
  Effect.catchTag("HostError", (error) => log(`hiding launcher failed: ${error.message}`)),
);

const open = Effect.fn("Launcher.open")(function* () {
  query = "";
  selected = 0;
  yield* updateRows;
  yield* host.show();
  yield* refresh;
});

const choose = Effect.fn("Launcher.choose")(function* (row: Row | undefined) {
  if (!row) return;
  const term = query;
  yield* close;
  if (row.kind === "answer") {
    yield* host.clipboard.writeText(row.answer.copy).pipe(
      Effect.catchTag("HostError", (error) => log(`copying answer failed: ${error.message}`)),
    );
    return;
  }
  yield* launch(row, term);
});

const watchClock = topic("clock").pipe(
  Stream.map((clock) => clock.hour12),
  Stream.changes,
  Stream.runForEach((next) => {
    hour12 = next;
    return updateRows;
  }),
);

function move(step: number) {
  selected = clampSelected(selected + step, rows.length);
}

function ResultRow({ row, chosen, theme }: { row: Row; chosen: boolean; theme: Theme }) {
  const { radius, spacing } = theme;
  const key = rowKey(row);
  return (
    <row
      key={key}
      height={rowHeight}
      padding={[0, spacing.item]}
      radius={Math.max(0, radius.surface - spacing.item)}
      style={chosen ? "highlight" : undefined}
      action={`open:${key}`}
      hoverAction={`hover:${key}`}
    >
      {row.kind === "answer" ? (
        <>
          <text font="icon" color={chosen ? "accent" : "foreground"} fontSize={18} width={iconSize} align="center">
            {"\u{F01FC}"}
          </text>
          <text color={chosen ? "accent" : "foreground"} font="title">
            {row.answer.result}
          </text>
          <spacer />
          <text color="dim">{row.answer.input}</text>
        </>
      ) : (
        <>
          <image path={row.kind === "app" ? row.path : settingsApp} width={iconSize} height={iconSize} />
          <text color={chosen ? "accent" : "foreground"}>{row.title}</text>
          <spacer />
          {row.kind === "pane" && <text color="dim">System Settings</text>}
        </>
      )}
      <text key="enter" color="accent" opacity={chosen ? 0.36 : 0}>
        ↵
      </text>
    </row>
  );
}

function shownRows() {
  return Math.min(Math.max(rows.length, 1), layout.rows);
}

function ResultsList({ theme }: { theme: Theme }): Gary.Node {
  const { spacing } = theme;
  if (!rows.length) {
    const message = apps.length ? `No apps or settings match “${query.trim()}”` : "Looking for apps…";
    return (
      <text key="empty" color="dim" height={rowHeight} padding={[0, spacing.item]}>
        {message}
      </text>
    );
  }
  return (
    <scroll key="results" height={shownRows() * rowHeight} gap={0} reveal={rows[selected] && rowKey(rows[selected])}>
      {rows.map((row, at) => (
        <ResultRow row={row} chosen={at === selected} theme={theme} />
      ))}
    </scroll>
  );
}

export default {
  surface: {
    anchors: { top: true, bottom: true, left: true, right: true },
    exclusionMode: "ignore",
    background: "backdrop",
  },

  effect: Effect.gen(function* () {
    panes = Option.getOrElse(yield* readStored("panes", Panes), () => []).map(
      (pane): Entry => ({ kind: "pane", ...pane }),
    );
    visits = Option.getOrElse(yield* readStored("visits", Visits), () => ({}));
    rates = Option.getOrNull(yield* readStored("rates", StoredRates));
    yield* updateRows;
    yield* Effect.forkScoped(watchClock);
    yield* Effect.forkScoped(Effect.repeat(refreshRates, Schedule.spaced("1 hour")));
    yield* Effect.forkScoped(refreshPanes);
    yield* refresh;
  }),

  render(state) {
    const width = state.display?.width ?? 1728;
    const height = state.display?.height ?? 1117;
    const { spacing } = state.theme;
    const cardHeight = (count: number) => 3 * spacing.item + headerHeight + count * rowHeight;
    return (
      <stack key="backdrop" width={width} height={height}>
        <row key="dim" width={width} height={height} background="scrim" action="close" />
        <column
          key="card"
          x={(width - cardWidth) / 2}
          y={4 * Math.round(height / 16)}
          width={cardWidth}
          height={listed() ? cardHeight(shownRows()) : 2 * spacing.item + headerHeight}
          gap={0}
          padding={spacing.item}
          style="picker"
        >
          <row key="search" height={headerHeight} padding={[0, spacing.item]}>
            <text font="icon" color="dim" fontSize={21} width={iconSize} align="center" y={0.5}>
              {"\u{F0349}"}
            </text>
            <input
              key="query"
              value={query}
              placeholder="Search apps and settings"
              change="filter"
              submit="submit"
              fontSize={18}
              width={cardWidth - 5 * spacing.item - iconSize}
              height={24}
            />
          </row>
          {listed() && (
            <>
              <row key="divider" height={0}>
                <row key="line" height={1} width={cardWidth - 2 * spacing.item} background="border" />
              </row>
              <column key="list" height={shownRows() * rowHeight + spacing.item} padding={[spacing.item, 0, 0, 0]}>
                <ResultsList theme={state.theme} />
              </column>
            </>
          )}
        </column>
      </stack>
    );
  },

  onKey(key) {
    if (key === "down" || key === "tab") move(1);
    else if (key === "up" || key === "shift+tab") move(-1);
    else if (key === "enter") return choose(rows[selected]);
    else return false;
    return true;
  },

  onAction(action, payload) {
    if (action === "filter" && typeof payload === "string") {
      query = payload;
      selected = 0;
      const error = search();
      return error ? log(error) : undefined;
    } else if (action === "submit") {
      return choose(rows[selected]);
    } else if (action === "close") {
      return close;
    } else if (action.startsWith("hover:") && payload === true) {
      const index = rows.findIndex((row) => rowKey(row) === action.slice("hover:".length));
      if (index >= 0) selected = index;
    } else if (action.startsWith("open:")) {
      return choose(rows.find((row) => rowKey(row) === action.slice("open:".length)));
    }
  },

  methods: {
    open,
    state: () => launcherSnapshot({ apps, panes, query, rows, selected }),
  },
} satisfies Gary.Menu;
