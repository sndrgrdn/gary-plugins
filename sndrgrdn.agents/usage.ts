import { Option, Schema } from "gary:effect";
import { providerIds, type Provider, type ProviderId, type Window } from "./topic";

const Text = Schema.optional(Schema.NullOr(Schema.String));
const Count = Schema.optional(Schema.NullOr(Schema.Number));
const JsonRecord = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

export const ClaudeCredentials = Schema.fromJsonString(
  Schema.Struct({
    claudeAiOauth: Schema.Struct({
      accessToken: Schema.String,
      refreshToken: Text,
      expiresAt: Schema.Number,
      scopes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      subscriptionType: Text,
    }),
  }),
);
export type ClaudeOAuthCredentials = typeof ClaudeCredentials.Type["claudeAiOauth"];

export const OAuthToken = Schema.fromJsonString(
  Schema.Struct({ access_token: Schema.String, refresh_token: Text, expires_in: Schema.Number, refresh_token_expires_in: Count }),
);
export type OAuthToken = typeof OAuthToken.Type;

export const OpenIdConfiguration = Schema.fromJsonString(Schema.Struct({ token_endpoint: Schema.String }));

const ClaudeLimit = Schema.Struct({
  kind: Schema.String,
  percent: Schema.Number,
  resets_at: Text,
  scope: Schema.optional(Schema.NullOr(Schema.Struct({ model: Schema.optional(Schema.NullOr(Schema.Struct({ display_name: Text }))) }))),
});
export const ClaudeUsage = Schema.fromJsonString(Schema.Struct({ limits: Schema.Array(ClaudeLimit) }));

const CodexWindow = Schema.optional(Schema.NullOr(Schema.Struct({ usedPercent: Schema.Number, windowDurationMins: Count, resetsAt: Count })));
const CodexReply = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Literal(2),
    result: Schema.optional(
      Schema.Struct({
        rateLimits: Schema.optional(Schema.NullOr(Schema.Struct({ primary: CodexWindow, secondary: CodexWindow, planType: Text }))),
      }),
    ),
    error: Schema.optional(Schema.Struct({ message: Schema.String })),
  }),
);
export type CodexReply = typeof CodexReply.Type;

export const GrokAuth = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({ auth_mode: Text, key: Text, expires_at: Text, refresh_token: Text, oidc_issuer: Text, oidc_client_id: Text }),
  ),
);
export type GrokAuthEntry = typeof GrokAuth.Type[string];

export const GrokBilling = Schema.fromJsonString(
  Schema.Struct({
    config: Schema.Struct({ currentPeriod: Schema.Struct({ type: Schema.String, start: Text, end: Text }), creditUsagePercent: Schema.Number }),
  }),
);

const OpenCodeCredentialObject = Schema.Struct({ type: Schema.String, access: Text, key: Text, expires: Count });
export const OpenCodeCredential = Schema.fromJsonString(OpenCodeCredentialObject);

const OpenCodeGoWindow = Schema.optional(Schema.NullOr(Schema.Struct({ status: Text, percent: Schema.Number, resetsAt: Text })));
export const OpenCodeGoUsage = Schema.fromJsonString(
  Schema.Struct({ usage: Schema.Struct({ rolling: OpenCodeGoWindow, weekly: OpenCodeGoWindow, monthly: OpenCodeGoWindow }) }),
);

export const StoredUsage = Schema.Struct({
  checkedAt: Schema.Finite,
  providers: Schema.Array(
    Schema.Struct({
      id: Schema.Literals(providerIds),
      plan: Schema.NullOr(Schema.String),
      windows: Schema.mutable(
        Schema.Array(Schema.Struct({ label: Schema.String, percent: Schema.Finite, resetsAt: Schema.NullOr(Schema.Finite), period: Schema.NullOr(Schema.Finite) })),
      ),
      fetchedAt: Schema.NullOr(Schema.Finite),
      problem: Schema.NullOr(
        Schema.Struct({
          kind: Schema.Literals(["signed-out", "unavailable", "rate-limited"]),
          message: Schema.String,
          retryAt: Schema.optional(Schema.Finite),
        }),
      ),
    }),
  ),
});
export type StoredProvider = typeof StoredUsage.Type["providers"][number];

export const DisabledProviders = Schema.Array(Schema.Literals(providerIds));

const hour = 3_600_000;
const day = 24 * hour;
const claudeKinds = [
  { prefix: "five_hour", label: "Session", period: 5 * hour },
  { prefix: "weekly", label: "Weekly", period: 7 * day },
  { prefix: "seven_day", label: "Weekly", period: 7 * day },
];
const durations: Record<number, string> = { 300: "Session", 10080: "Weekly", 43200: "Monthly" };
const periods: Record<string, string> = { DAILY: "Daily", WEEKLY: "Weekly", MONTHLY: "Monthly" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function time(text: string | null | undefined) {
  if (!text) return null;
  const value = Date.parse(text.replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(value) ? null : value;
}

export function isExpired(expiresAt: number, now: number, margin: number) {
  return expiresAt <= now + margin;
}

export function parseClaudeAccount(stdout: string): string | null {
  return /"acct"<blob>="([^"]*)"/.exec(stdout)?.[1] ?? null;
}

export function mergeClaudeCredentials(text: string, credentials: ClaudeOAuthCredentials, token: OAuthToken, now: number): string | null {
  const stored = Option.getOrNull(Schema.decodeUnknownOption(JsonRecord)(text));
  if (!stored) return null;
  const existingOauth = isRecord(stored.claudeAiOauth) ? stored.claudeAiOauth : {};
  return JSON.stringify({
    ...stored,
    claudeAiOauth: {
      ...existingOauth,
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? credentials.refreshToken,
      expiresAt: now + token.expires_in * 1000,
      ...(token.refresh_token_expires_in ? { refreshTokenExpiresAt: now + token.refresh_token_expires_in * 1000 } : {}),
    },
  });
}

export function mergeGrokAuth(text: string, id: string, entry: GrokAuthEntry, token: OAuthToken, now: number): string | null {
  const stored = Option.getOrNull(Schema.decodeUnknownOption(JsonRecord)(text));
  if (!stored) return null;
  const existingEntry = isRecord(stored[id]) ? stored[id] : {};
  return JSON.stringify(
    {
      ...stored,
      [id]: {
        ...existingEntry,
        key: token.access_token,
        refresh_token: token.refresh_token ?? entry.refresh_token,
        expires_at: new Date(now + token.expires_in * 1000).toISOString(),
      },
    },
    null,
    2,
  );
}

function extractOpenCodeKey(credential: typeof OpenCodeCredentialObject.Type, now: number, expiryMargin: number): string | null {
  if (credential.type === "oauth") {
    return credential.expires && isExpired(credential.expires, now, expiryMargin) ? null : (credential.access ?? null);
  }
  return credential.key ?? null;
}

export function decodeOpenCodeKey(text: string, now: number, expiryMargin: number): string | null {
  return Option.match(Schema.decodeUnknownOption(OpenCodeCredential)(text.trim()), {
    onNone: () => null,
    onSome: (credential) => extractOpenCodeKey(credential, now, expiryMargin),
  });
}

export function decodeOpenCodeAuthFileKey(text: string, now: number, expiryMargin: number): string | null {
  const entries = Option.getOrNull(Schema.decodeUnknownOption(JsonRecord)(text));
  const entry = entries?.["opencode-go"] ?? entries?.["opencode"];
  if (!entry) return null;
  return Option.match(Schema.decodeUnknownOption(OpenCodeCredentialObject)(entry), {
    onNone: () => null,
    onSome: (credential) => extractOpenCodeKey(credential, now, expiryMargin),
  });
}

export function claudeWindows(limits: typeof ClaudeUsage.Type["limits"]): Window[] {
  return limits.map((limit) => {
    const kind = claudeKinds.find((each) => limit.kind.startsWith(each.prefix));
    const label = kind?.label ?? capitalize(limit.kind.replaceAll("_", " "));
    const model = limit.scope?.model?.display_name;
    return {
      label: model ? `${model} ${label.toLowerCase()}` : label,
      percent: limit.percent,
      resetsAt: time(limit.resets_at),
      period: kind?.period ?? null,
    };
  });
}

export function codexReply(line: string): CodexReply | null {
  return Option.getOrNull(Schema.decodeUnknownOption(CodexReply)(line));
}

function durationLabel(minutes: number | null | undefined) {
  if (!minutes) return "Limit";
  return durations[minutes] ?? `${Math.round(minutes / 60)}h`;
}

export function codexWindows(limits: NonNullable<NonNullable<CodexReply["result"]>["rateLimits"]>): Window[] {
  return [limits.primary, limits.secondary].flatMap((window) =>
    window
      ? [
          {
            label: durationLabel(window.windowDurationMins),
            percent: window.usedPercent,
            resetsAt: window.resetsAt ? window.resetsAt * 1000 : null,
            period: window.windowDurationMins ? window.windowDurationMins * 60_000 : null,
          },
        ]
      : [],
  );
}

export function grokWindows(config: typeof GrokBilling.Type["config"]): Window[] {
  const start = time(config.currentPeriod.start);
  const resetsAt = time(config.currentPeriod.end);
  return [
    {
      label: periodLabel(config.currentPeriod.type),
      percent: config.creditUsagePercent,
      resetsAt,
      period: start !== null && resetsAt !== null ? resetsAt - start : null,
    },
  ];
}

function monthBefore(milliseconds: number) {
  const date = new Date(milliseconds);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return milliseconds - date.getTime();
}

export function openCodeGoWindows(usage: typeof OpenCodeGoUsage.Type["usage"]): Window[] {
  const windows = [
    { label: "Session", window: usage.rolling, period: () => 5 * hour },
    { label: "Weekly", window: usage.weekly, period: () => 7 * day },
    { label: "Monthly", window: usage.monthly, period: monthBefore },
  ];
  return windows.flatMap(({ label, window, period }) => {
    if (!window) return [];
    const resetsAt = time(window.resetsAt);
    const percent = window.status === "rate-limited" ? Math.max(100, window.percent) : window.percent;
    return [{ label, percent, resetsAt, period: resetsAt === null ? null : period(resetsAt) }];
  });
}

export function periodLabel(type: string) {
  const period = type.replace(/^USAGE_PERIOD_TYPE_/, "");
  return periods[period] ?? capitalize(period.toLowerCase());
}

export function buildInitialProviders(
  definitions: readonly { readonly id: ProviderId; readonly name: string }[],
  stored: readonly StoredProvider[] | undefined,
  disabled: readonly ProviderId[],
): Provider[] {
  return definitions.map(({ id, name }) => ({
    id,
    name,
    enabled: !disabled.includes(id),
    plan: null,
    windows: [],
    fetchedAt: null,
    problem: null,
    ...stored?.find((provider) => provider.id === id),
  }));
}

export function isProviderEnabled(providers: readonly Provider[], id: ProviderId) {
  return providers.some((provider) => provider.id === id && provider.enabled);
}

export function isProviderBackingOff(providers: readonly Provider[], id: ProviderId, now: number) {
  return providers.some((provider) => provider.id === id && (provider.problem?.retryAt ?? 0) > now);
}

export function duration(milliseconds: number) {
  if (!(milliseconds > 0)) return "";
  const minutes = Math.floor(milliseconds / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${Math.max(1, minutes)}m`;
}

export function clock(milliseconds: number) {
  const date = new Date(milliseconds);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function pace(window: Window, now: number) {
  if (window.resetsAt === null || window.period === null) return null;
  const elapsed = window.period - (window.resetsAt - now);
  if (!(elapsed > 0 && elapsed <= window.period)) return null;
  const expected = (100 * elapsed) / window.period;
  const runsOutIn = window.percent > 0 ? ((100 - window.percent) * elapsed) / window.percent : Infinity;
  return { expected, runsOutIn: runsOutIn < window.resetsAt - now ? runsOutIn : null };
}

export function alarming(percent: number) {
  return percent >= 90;
}

export function anyAlarming(providers: readonly Provider[]) {
  return providers.some((provider) => provider.enabled && !provider.problem && provider.windows.some((window) => alarming(window.percent)));
}
