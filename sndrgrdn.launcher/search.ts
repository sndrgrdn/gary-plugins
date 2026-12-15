import { calculate, type Answer } from "./calculate";
import * as Calculator from "./oma-cast/Calculator";
import * as Frecency from "./oma-cast/Frecency";
import * as Ranker from "./oma-cast/Ranker";

export type Entry =
  | { readonly kind: "app"; readonly id: string; readonly title: string; readonly path: string }
  | { readonly kind: "pane"; readonly id: string; readonly title: string };

export type Row = { readonly kind: "answer"; readonly answer: Answer } | Entry;
export type VisitsMap = { readonly [id: string]: Frecency.Visits };
export type ZoneCache = { readonly at: number; readonly offsets: { readonly [zone: string]: number } };
export type LauncherSnapshot = {
  apps: number;
  panes: number;
  query: string;
  calculation: string | null;
  rules: string[];
  selected: string | null;
  results: string[];
};

type Candidate = Entry & {
  type: "application" | "preference";
  frecency: number;
  openedAt: number | null;
  searchTerms: Frecency.SearchTerm[];
};

const zoneNames = Calculator.zoneList();
const zonesMaxAgeMs = 10 * 60_000;
const rankType = { app: "application", pane: "preference" } as const;

export const emptyZoneCache: ZoneCache = { at: 0, offsets: {} };

function timezoneOffsetMinutes(zone: string, at: number): number {
  const name =
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value ?? "GMT";
  const [, sign, hours, minutes] = /^GMT(?:([+-])(\d\d):(\d\d))?$/.exec(name) ?? [];
  return sign ? (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0;
}

export function resolveZoneOffsets(cache: ZoneCache, nowMs: number): ZoneCache {
  if (nowMs - cache.at <= zonesMaxAgeMs) return cache;
  return {
    at: nowMs,
    offsets: Object.fromEntries(zoneNames.map((zone) => [zone, timezoneOffsetMinutes(zone, nowMs)])),
  };
}

export function evaluateQuery(
  query: string,
  env: Calculator.Env,
): { readonly answer: Answer | null; readonly error: string | null } {
  try {
    return { answer: calculate(query, env), error: null };
  } catch (error) {
    return { answer: null, error: `calculating “${query}” failed: ${error}` };
  }
}

function toCandidate(entry: Entry, visits: VisitsMap, nowMs: number): Candidate {
  const seen = visits[entry.id];
  return {
    ...entry,
    type: rankType[entry.kind],
    frecency: seen ? Frecency.score(seen.anchor, nowMs / 1000) : 1,
    openedAt: seen?.openedAt ?? null,
    searchTerms: seen?.searchTerms ?? [],
  };
}

export function rankRows(input: {
  readonly apps: readonly Entry[];
  readonly panes: readonly Entry[];
  readonly visits: VisitsMap;
  readonly query: string;
  readonly nowMs: number;
  readonly listEntries: boolean;
  readonly limit: number;
  readonly answer: Answer | null;
}): readonly Row[] {
  const entries: readonly Entry[] = input.listEntries
    ? Ranker.rank(
        [...input.apps, ...input.panes].map((entry) => toCandidate(entry, input.visits, input.nowMs)),
        input.query,
        { nowMs: input.nowMs },
      )
        .slice(0, input.limit)
        .map((ranked) => ranked.candidate)
    : [];
  return input.answer ? [{ kind: "answer", answer: input.answer }, ...entries] : entries;
}

export function clampSelected(selected: number, count: number): number {
  return Math.max(0, Math.min(selected, count - 1));
}

export function rowKey(row: Row): string {
  return row.kind === "answer" ? "calculation" : row.kind === "app" ? row.path : row.id;
}

export function launcherSnapshot(input: {
  readonly apps: readonly Entry[];
  readonly panes: readonly Entry[];
  readonly query: string;
  readonly rows: readonly Row[];
  readonly selected: number;
}): LauncherSnapshot {
  const label = (row: Row) => (row.kind === "answer" ? row.answer.result : row.title);
  const answered = input.rows[0]?.kind === "answer" ? input.rows[0].answer : null;
  const active = input.rows[input.selected];
  return {
    apps: input.apps.length,
    panes: input.panes.length,
    query: input.query,
    calculation: answered?.result ?? null,
    rules: answered?.rules ?? [],
    selected: active ? label(active) : null,
    results: input.rows
      .filter((row) => row.kind !== "answer")
      .slice(0, 10)
      .map(label),
  };
}
