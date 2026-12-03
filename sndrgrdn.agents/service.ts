import { Effect, Option, Schema, Stream, fetch, host, topic } from "gary:effect";
import { providerIds, type Problem, type Provider, type ProviderId, type Window } from "./topic";
import {
  ClaudeCredentials,
  ClaudeUsage,
  GrokAuth,
  GrokBilling,
  OAuthToken,
  OpenCodeCredential,
  OpenCodeGoUsage,
  OpenIdConfiguration,
  capitalize,
  clock,
  claudeWindows,
  codexReply,
  codexWindows,
  openCodeGoWindows,
  periodLabel,
  time,
} from "./usage";

type Usage = { plan: string | null; windows: Window[] };
type Collector = { id: ProviderId; name: string; collect: Effect.Effect<Usage, Problem> };

const signedOut = (message: string): Problem => ({ kind: "signed-out", message });
const unavailable = (message: string): Problem => ({ kind: "unavailable", message });
const rateLimitBackoff = 5 * 60_000;
const rateLimited = (): Problem => {
  const retryAt = Date.now() + rateLimitBackoff;
  return { kind: "rate-limited", message: `Rate limited, retrying at ${clock(retryAt)}`, retryAt };
};

const claudeSignIn = "Run `claude auth login`";
const claudeKeychainItem = "Claude Code-credentials";
const claudeClientId = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const claudeFolder = "~/.claude";
const claudeLockName = ".oauth_refresh.lock";
const claudeLock = `${claudeFolder}/${claudeLockName}`;
const claudeLockStale = 60_000;
const keychainCommandLimit = 4032;
const grokSignIn = "Run `grok login`";
const grokAuthFile = "~/.grok/auth.json";
const grokLock = "~/.grok/auth.json.lock";
const expiryMargin = 60_000;
const openCodeSignIn = "Run `opencode`, then /connect and sign in to OpenCode";
const openCodeAuthFile = "~/.local/share/opencode/auth.json";
const openCodeScript = `db="\${XDG_DATA_HOME:-$HOME/.local/share}/opencode/opencode.db"; [ -f "$db" ] || exit 3; exec sqlite3 -readonly -noheader "$db" "select value from credential where integration_id = 'opencode' and active = 1 order by time_updated desc limit 1"`;
const codexMessages = [
  { id: 1, method: "initialize", params: { clientInfo: { name: "gary-agents", version: "1" } } },
  { method: "initialized", params: {} },
  { id: 2, method: "account/rateLimits/read", params: {} },
];
const codexScript = `command -v codex >/dev/null || exit 127; { printf '%s\\n' ${codexMessages.map((message) => `'${JSON.stringify(message)}'`).join(" ")}; exec tail -f /dev/null; } | codex -s read-only -a on-request app-server 2>/dev/null`;

const expired = (expiresAt: number) => expiresAt <= Date.now() + expiryMargin;

const request = Effect.fn("Agents.request")(function* (url: string, options: Gary.FetchOptions, signIn: string) {
  const response = yield* fetch(url, options).pipe(Effect.mapError((error) => unavailable(error.message)));
  if (response.status === 429) return yield* Effect.fail(rateLimited());
  if (response.status === 400 || response.status === 401 || response.status === 403) return yield* Effect.fail(signedOut(signIn));
  if (response.status !== 200) return yield* Effect.fail(unavailable(`The request to ${url.split("/")[2]} failed with HTTP ${response.status}`));
  return response.text;
});

const exec = (argv: string[], options?: Gary.ExecOptions) => host.exec(argv, options).pipe(Effect.mapError((error) => unavailable(error.message)));

const renew = Effect.fn("Agents.renew")(function* (url: string, options: Gary.FetchOptions, signIn: string) {
  const body = yield* request(url, { ...options, method: "POST" }, signIn);
  return yield* Schema.decodeUnknownEffect(OAuthToken)(body).pipe(Effect.mapError(() => unavailable("Unexpected token response")));
});

const hex = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, "0")).join("");

const readClaude = Effect.gen(function* () {
  const result = yield* exec(["security", "find-generic-password", "-s", claudeKeychainItem, "-w"]);
  if (result.status !== 0) return yield* Effect.fail(signedOut(claudeSignIn));
  const { claudeAiOauth: credentials } = yield* Schema.decodeUnknownEffect(ClaudeCredentials)(result.stdout).pipe(
    Effect.mapError(() => unavailable("Claude Code's credentials are unreadable")),
  );
  return { text: result.stdout, credentials };
});

const writeClaude = Effect.fn("Agents.writeClaude")(function* (text: string) {
  const attributes = yield* exec(["security", "find-generic-password", "-s", claudeKeychainItem]);
  const account = /"acct"<blob>="([^"]*)"/.exec(attributes.stdout)?.[1];
  if (account === undefined) return yield* Effect.fail(unavailable("Claude Code's keychain item has no account"));
  const password = hex(text);
  const command = `add-generic-password -U -a "${account}" -s "${claudeKeychainItem}" -X "${password}"\n`;
  const result =
    command.length > keychainCommandLimit
      ? yield* exec(["security", "add-generic-password", "-U", "-a", account, "-s", claudeKeychainItem, "-X", password])
      : yield* exec(["security", "-i"], { stdin: command });
  const saved = yield* readClaude;
  if (result.status !== 0 || saved.text.trim() !== text) return yield* Effect.fail(unavailable("Saving Claude Code's new token failed"));
});

const refreshClaude = Effect.gen(function* () {
  const { text, credentials } = yield* readClaude;
  if (!expired(credentials.expiresAt)) return credentials;
  if (!credentials.refreshToken) return yield* Effect.fail(signedOut(claudeSignIn));
  const token = yield* renew(
    "https://platform.claude.com/v1/oauth/token",
    {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: credentials.refreshToken,
        client_id: claudeClientId,
        scope: (credentials.scopes ?? []).join(" "),
      }),
    },
    claudeSignIn,
  );
  const stored = JSON.parse(text);
  const now = Date.now();
  stored.claudeAiOauth = {
    ...stored.claudeAiOauth,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? credentials.refreshToken,
    expiresAt: now + token.expires_in * 1000,
    ...(token.refresh_token_expires_in ? { refreshTokenExpiresAt: now + token.refresh_token_expires_in * 1000 } : {}),
  };
  yield* writeClaude(JSON.stringify(stored));
  return { ...credentials, accessToken: token.access_token };
});

const lockClaude = Effect.gen(function* () {
  if (yield* host.mkdir(claudeLock)) return true;
  const lock = (yield* host.list(claudeFolder)).find((entry) => entry.name === claudeLockName);
  if (!lock || lock.modified > Date.now() - claudeLockStale) return false;
  yield* host.remove(claudeLock);
  return yield* host.mkdir(claudeLock);
}).pipe(Effect.mapError((error) => unavailable(error.message)));

const claudeToken = Effect.gen(function* () {
  const { credentials } = yield* readClaude;
  if (!expired(credentials.expiresAt)) return credentials;
  return yield* Effect.acquireUseRelease(
    lockClaude,
    (locked) => (locked ? refreshClaude : Effect.fail(unavailable("Claude Code is refreshing its token"))),
    (locked) => (locked ? Effect.ignore(host.remove(claudeLock)) : Effect.void),
  );
});

const claude = Effect.gen(function* () {
  const credentials = yield* claudeToken;
  const body = yield* request(
    "https://api.anthropic.com/api/oauth/usage",
    { headers: { Authorization: `Bearer ${credentials.accessToken}`, "anthropic-beta": "oauth-2025-04-20" } },
    claudeSignIn,
  );
  const usage = yield* Schema.decodeUnknownEffect(ClaudeUsage)(body).pipe(Effect.mapError(() => unavailable("Unexpected usage response")));
  return { plan: credentials.subscriptionType ? capitalize(credentials.subscriptionType) : null, windows: claudeWindows(usage.limits) };
});

const codex = Effect.gen(function* () {
  const found = yield* host.spawn(["/bin/sh", "-c", codexScript]).pipe(
    Stream.map(codexReply),
    Stream.filter((reply) => reply !== null),
    Stream.runHead,
    Effect.timeoutOption("10 seconds"),
    Effect.mapError((error) => (error.message.endsWith("status 127") ? signedOut("Install the codex CLI") : unavailable(error.message))),
  );
  const reply = Option.getOrNull(Option.flatten(found));
  if (!reply) return yield* Effect.fail(unavailable("Codex did not report its limits"));
  if (reply.error) return yield* Effect.fail(unavailable(reply.error.message));
  const limits = reply.result?.rateLimits;
  return { plan: limits?.planType ? capitalize(limits.planType) : null, windows: limits ? codexWindows(limits) : [] };
});

const refreshGrok = Effect.fn("Agents.refreshGrok")(function* (text: string, id: string, entry: typeof GrokAuth.Type[string]) {
  if (!entry.refresh_token || !entry.oidc_issuer || !entry.oidc_client_id) return yield* Effect.fail(signedOut(grokSignIn));
  const discovery = yield* request(`${entry.oidc_issuer}/.well-known/openid-configuration`, {}, grokSignIn);
  const configuration = yield* Schema.decodeUnknownEffect(OpenIdConfiguration)(discovery).pipe(
    Effect.mapError(() => unavailable("Unexpected sign-in configuration")),
  );
  const form = { grant_type: "refresh_token", refresh_token: entry.refresh_token, client_id: entry.oidc_client_id };
  const token = yield* renew(
    configuration.token_endpoint,
    {
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: Object.entries(form)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join("&"),
    },
    grokSignIn,
  );
  const stored = JSON.parse(text);
  stored[id] = {
    ...stored[id],
    key: token.access_token,
    refresh_token: token.refresh_token ?? entry.refresh_token,
    expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
  };
  yield* host.writeFile(grokAuthFile, JSON.stringify(stored, null, 2)).pipe(Effect.mapError((error) => unavailable(error.message)));
  return token.access_token;
});

const readGrok = Effect.gen(function* () {
  const text = yield* host.readFile(grokAuthFile).pipe(Effect.mapError(() => signedOut(grokSignIn)));
  const entries = Object.entries(
    yield* Schema.decodeUnknownEffect(GrokAuth)(text).pipe(Effect.mapError(() => unavailable("grok's credentials are unreadable"))),
  );
  const [id, entry] = entries.find(([, each]) => each.auth_mode === "oidc") ?? entries[0] ?? [];
  if (!id || !entry?.key) return yield* Effect.fail(signedOut(grokSignIn));
  const expires = time(entry.expires_at);
  return { text, id, entry, key: entry.key, expired: expires !== null && expired(expires) };
});

const grokKey = Effect.gen(function* () {
  const read = yield* readGrok;
  if (!read.expired) return read.key;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      yield* host.lockFile(grokLock).pipe(
        Effect.mapError((error) =>
          unavailable(error.message.endsWith("is locked by another process") ? "grok is refreshing its token" : error.message),
        ),
      );
      const { text, id, entry, key, expired } = yield* readGrok;
      return expired ? yield* refreshGrok(text, id, entry) : key;
    }),
  );
});

const grok = Effect.gen(function* () {
  const key = yield* grokKey;
  const body = yield* request(
    "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
    { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } },
    grokSignIn,
  );
  const { config } = yield* Schema.decodeUnknownEffect(GrokBilling)(body).pipe(Effect.mapError(() => unavailable("Unexpected billing response")));
  const start = time(config.currentPeriod.start);
  const resetsAt = time(config.currentPeriod.end);
  const window: Window = {
    label: periodLabel(config.currentPeriod.type),
    percent: config.creditUsagePercent,
    resetsAt,
    period: start !== null && resetsAt !== null ? resetsAt - start : null,
  };
  return { plan: null, windows: [window] };
});

const decodeOpenCodeKey = (text: string) =>
  Option.match(Schema.decodeUnknownOption(OpenCodeCredential)(text.trim()), {
    onNone: () => null,
    onSome: (credential) => {
      if (credential.type === "oauth") return credential.expires && expired(credential.expires) ? null : (credential.access ?? null);
      return credential.key ?? null;
    },
  });

const openCodeKeyFromAuthFile = host.readFile(openCodeAuthFile).pipe(
  Effect.map((text) => {
    const entries = Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))(text));
    const entry = entries?.["opencode-go"] ?? entries?.["opencode"];
    return entry ? decodeOpenCodeKey(JSON.stringify(entry)) : null;
  }),
  Effect.orElseSucceed(() => null),
);

const openCodeKey = Effect.gen(function* () {
  const result = yield* exec(["/bin/sh", "-c", openCodeScript]);
  const key = result.status === 0 ? decodeOpenCodeKey(result.stdout) : null;
  if (key) return key;
  const fallback = yield* openCodeKeyFromAuthFile;
  if (fallback) return fallback;
  return yield* Effect.fail(signedOut(openCodeSignIn));
});

const openCodeGo = Effect.gen(function* () {
  const key = yield* openCodeKey;
  const response = yield* fetch("https://opencode.ai/zen/go/v1/usage", { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } }).pipe(
    Effect.mapError((error) => unavailable(error.message)),
  );
  if (response.status === 429) return yield* Effect.fail(rateLimited());
  if (response.status === 401) return yield* Effect.fail(signedOut(openCodeSignIn));
  if (response.status === 403) return yield* Effect.fail(unavailable("This OpenCode account has no Go subscription"));
  if (response.status !== 200) return yield* Effect.fail(unavailable(`The request to opencode.ai failed with HTTP ${response.status}`));
  const { usage } = yield* Schema.decodeUnknownEffect(OpenCodeGoUsage)(response.text).pipe(
    Effect.mapError(() => unavailable("Unexpected usage response")),
  );
  return { plan: null, windows: openCodeGoWindows(usage) };
});

const collectors: Collector[] = [
  { id: "claude", name: "Claude", collect: claude },
  { id: "codex", name: "Codex", collect: codex },
  { id: "grok", name: "Grok", collect: grok },
  { id: "opencode-go", name: "OpenCode Go", collect: openCodeGo },
];

const period = 5 * 60_000;
const staleAfter = 60_000;
const Stored = Schema.Struct({
  checkedAt: Schema.Finite,
  providers: Schema.Array(
    Schema.Struct({
      id: Schema.Literals(providerIds),
      plan: Schema.NullOr(Schema.String),
      windows: Schema.mutable(
        Schema.Array(Schema.Struct({ label: Schema.String, percent: Schema.Finite, resetsAt: Schema.NullOr(Schema.Finite), period: Schema.NullOr(Schema.Finite) })),
      ),
      fetchedAt: Schema.NullOr(Schema.Finite),
      problem: Schema.NullOr(Schema.Struct({ kind: Schema.Literals(["signed-out", "unavailable", "rate-limited"]), message: Schema.String, retryAt: Schema.optional(Schema.Finite) })),
    }),
  ),
});

const Disabled = Schema.Array(Schema.Literals(providerIds));

const stored = Option.getOrNull(Schema.decodeUnknownOption(Stored)(Effect.runSync(host.storage.get("usage"))));
const disabled = Option.getOrElse(Schema.decodeUnknownOption(Disabled)(Effect.runSync(host.storage.get("disabled"))), (): readonly ProviderId[] => []);
let providers: Provider[] = collectors.map(({ id, name }) => ({
  id,
  name,
  enabled: !disabled.includes(id),
  plan: null,
  windows: [],
  fetchedAt: null,
  problem: null,
  ...stored?.providers.find((provider) => provider.id === id),
}));
const enabled = (id: ProviderId) => providers.some((provider) => provider.id === id && provider.enabled);
let checkedAt = stored?.checkedAt ?? 0;
let refreshing = false;

const publish = Effect.suspend(() => host.publish({ providers }));
const save = Effect.suspend(() =>
  host.storage.set("usage", { checkedAt, providers: providers.map(({ enabled: _, ...provider }) => provider) }),
);
const saveDisabled = Effect.suspend(() =>
  host.storage.set("disabled", providers.filter((provider) => !provider.enabled).map((provider) => provider.id)),
);

const collect = ({ id, name, collect }: Collector) =>
  collect.pipe(
    Effect.tapError((problem) => Effect.ignore(host.log(`${name}: ${problem.message}`))),
    Effect.match({
      onSuccess: (usage) => (provider: Provider): Provider => ({ ...provider, ...usage, fetchedAt: Date.now(), problem: null }),
      onFailure: (problem) => (provider: Provider): Provider => ({ ...provider, problem }),
    }),
    Effect.flatMap((change) => {
      providers = providers.map((provider) => (provider.id === id ? change(provider) : provider));
      return publish;
    }),
    Effect.catch((error) => Effect.ignore(host.log(`publishing ${name} failed: ${error.message}`))),
  );

const backingOff = (id: ProviderId) =>
  providers.some((provider) => provider.id === id && (provider.problem?.retryAt ?? 0) > Date.now());

const refresh = Effect.suspend(() => {
  if (refreshing) return Effect.void;
  refreshing = true;
  checkedAt = Date.now();
  return Effect.forEach(collectors.filter(({ id }) => enabled(id) && !backingOff(id)), collect, { concurrency: "unbounded", discard: true }).pipe(
    Effect.andThen(Effect.ignore(save)),
    Effect.ensuring(Effect.sync(() => void (refreshing = false))),
    Effect.uninterruptible,
  );
});

const setEnabled = (id: string, on: boolean) =>
  Effect.gen(function* () {
    const collector = collectors.find((each) => each.id === id);
    if (!collector) return yield* Effect.fail(new Error(`Unknown provider ${id}; use one of ${providerIds.join(", ")}`));
    providers = providers.map((provider) => (provider.id === id ? { ...provider, enabled: on } : provider));
    yield* Effect.ignore(saveDisabled);
    yield* Effect.ignore(publish);
    if (on && !backingOff(collector.id)) yield* Effect.forkDetach(Effect.andThen(collect(collector), Effect.ignore(save)));
    return { providers };
  });

const poll = Effect.suspend(() => {
  const wait = checkedAt + period - Date.now();
  return wait > 0 ? Effect.sleep(wait) : refresh;
}).pipe(Effect.forever);

export default {
  effect: Effect.andThen(
    Effect.ignore(publish),
    topic("session").pipe(
      Stream.map((session) => session.locked),
      Stream.changes,
      Stream.switchMap((locked) => (locked ? Stream.empty : Stream.fromEffect(poll))),
      Stream.runDrain,
    ),
  ),

  methods: {
    enable: (id: string) => setEnabled(id, true),
    disable: (id: string) => setEnabled(id, false),
    toggle: (id: string) => setEnabled(id, !enabled(id as ProviderId)),
    refresh: () => Effect.map(refresh, () => ({ providers })),
    refreshIfStale: () => Effect.map(Date.now() - checkedAt < staleAfter ? Effect.void : refresh, () => ({ providers })),
    state: () => ({ providers }),
  },
} satisfies Gary.Service;
