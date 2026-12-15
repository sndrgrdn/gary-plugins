import { Deferred, Effect, Option, Ref, Schema, Scope, Stream, fetch, host, topic } from "gary:effect";
import { providerIds, type Problem, type Provider, type ProviderId, type Window } from "./topic";
import {
  ClaudeCredentials,
  ClaudeUsage,
  DisabledProviders,
  GrokAuth,
  GrokBilling,
  OAuthToken,
  OpenCodeGoUsage,
  OpenIdConfiguration,
  StoredUsage,
  buildInitialProviders,
  capitalize,
  claudeWindows,
  clock,
  codexReply,
  codexWindows,
  decodeOpenCodeAuthFileKey,
  decodeOpenCodeKey,
  grokWindows,
  isExpired,
  isProviderBackingOff,
  isProviderEnabled,
  mergeClaudeCredentials,
  mergeGrokAuth,
  openCodeGoWindows,
  parseClaudeAccount,
  time,
  type GrokAuthEntry,
} from "./usage";

type Usage = { plan: string | null; windows: Window[] };
type Collector = { readonly id: ProviderId; readonly name: string; readonly collect: Effect.Effect<Usage, Problem> };
type RefreshState =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "InFlight"; readonly gate: Deferred.Deferred<void> };
type ServiceState = {
  readonly providers: readonly Provider[];
  readonly checkedAt: number;
  readonly refresh: RefreshState;
};
type RefreshClaim =
  | { readonly kind: "join"; readonly gate: Deferred.Deferred<void> }
  | { readonly kind: "run"; readonly targets: readonly Collector[] };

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

const period = 5 * 60_000;
const staleAfter = 60_000;

const request = Effect.fn("Agents.request")(function* (url: string, options: Gary.FetchOptions, signIn: string) {
  const response = yield* fetch(url, options).pipe(Effect.mapError((error) => unavailable(error.message)));
  if (response.status === 429) return yield* Effect.fail(rateLimited());
  if (response.status === 400 || response.status === 401 || response.status === 403) return yield* Effect.fail(signedOut(signIn));
  if (response.status !== 200) return yield* Effect.fail(unavailable(`The request to ${url.split("/")[2]} failed with HTTP ${response.status}`));
  return response.text;
});

const exec = (argv: string[], options?: Gary.ExecOptions) =>
  host.exec(argv, options).pipe(Effect.mapError((error) => unavailable(error.message)));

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
  const account = parseClaudeAccount(attributes.stdout);
  if (account === null) return yield* Effect.fail(unavailable("Claude Code's keychain item has no account"));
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
  if (!isExpired(credentials.expiresAt, Date.now(), expiryMargin)) return credentials;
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
  const updated = mergeClaudeCredentials(text, credentials, token, Date.now());
  if (updated === null) return yield* Effect.fail(unavailable("Claude Code's credentials are unreadable"));
  yield* writeClaude(updated);
  return { ...credentials, accessToken: token.access_token };
});

const tryLockClaude = Effect.gen(function* () {
  if (yield* host.mkdir(claudeLock)) return true;
  const lock = (yield* host.list(claudeFolder)).find((entry) => entry.name === claudeLockName);
  if (!lock || lock.modified > Date.now() - claudeLockStale) return false;
  yield* host.remove(claudeLock);
  return yield* host.mkdir(claudeLock);
}).pipe(
  Effect.mapError((error) => unavailable(error.message)),
  Effect.filterOrFail((locked) => locked, () => unavailable("Claude Code is refreshing its token")),
);

const acquireClaudeLock = Effect.acquireRelease(tryLockClaude, () => Effect.ignore(host.remove(claudeLock)));

const claudeToken = Effect.gen(function* () {
  const { credentials } = yield* readClaude;
  if (!isExpired(credentials.expiresAt, Date.now(), expiryMargin)) return credentials;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      yield* acquireClaudeLock;
      return yield* refreshClaude;
    }),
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

const refreshGrok = Effect.fn("Agents.refreshGrok")(function* (text: string, id: string, entry: GrokAuthEntry) {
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
  const updated = mergeGrokAuth(text, id, entry, token, Date.now());
  if (updated === null) return yield* Effect.fail(unavailable("grok's credentials are unreadable"));
  yield* host.writeFile(grokAuthFile, updated).pipe(Effect.mapError((error) => unavailable(error.message)));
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
  return { text, id, entry, key: entry.key, expired: expires !== null && isExpired(expires, Date.now(), expiryMargin) };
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
  return { plan: null, windows: grokWindows(config) };
});

const openCodeKeyFromAuthFile = host.readFile(openCodeAuthFile).pipe(
  Effect.map((text) => decodeOpenCodeAuthFileKey(text, Date.now(), expiryMargin)),
  Effect.orElseSucceed(() => null),
);

const openCodeKey = Effect.gen(function* () {
  const result = yield* exec(["/bin/sh", "-c", openCodeScript]);
  const key = result.status === 0 ? decodeOpenCodeKey(result.stdout, Date.now(), expiryMargin) : null;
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

const collectors: readonly Collector[] = [
  { id: "claude", name: "Claude", collect: claude },
  { id: "codex", name: "Codex", collect: codex },
  { id: "grok", name: "Grok", collect: grok },
  { id: "opencode-go", name: "OpenCode Go", collect: openCodeGo },
];

let stateRef: Ref.Ref<ServiceState> | null = null;
let pluginScope: Scope.Scope | null = null;

const logMessage = (message: string) => Effect.ignore(host.log(message));

const readStorage = (key: string) =>
  host.storage.get(key).pipe(
    Effect.catchTag("HostError", (error) => logMessage(`reading storage ${key} failed: ${error.message}`).pipe(Effect.as(undefined))),
  );

const getState: Effect.Effect<Ref.Ref<ServiceState>> = Effect.gen(function* () {
  if (stateRef !== null) return stateRef;
  const [rawUsage, rawDisabled] = yield* Effect.all([readStorage("usage"), readStorage("disabled")]);
  if (stateRef !== null) return stateRef;
  const stored = Option.getOrNull(Schema.decodeUnknownOption(StoredUsage)(rawUsage));
  const disabled = Option.getOrElse(Schema.decodeUnknownOption(DisabledProviders)(rawDisabled), (): readonly ProviderId[] => []);
  const ref = yield* Ref.make<ServiceState>({
    providers: buildInitialProviders(collectors, stored?.providers, disabled),
    checkedAt: stored?.checkedAt ?? 0,
    refresh: { _tag: "Idle" },
  });
  stateRef = ref;
  return ref;
});

const publishProviders = (providers: readonly Provider[], label = "state") =>
  host.publish({ providers: [...providers] }).pipe(
    Effect.catchTag("HostError", (error) => logMessage(`publishing ${label} failed: ${error.message}`)),
  );

const currentTopic = Effect.gen(function* () {
  const ref = yield* getState;
  const { providers } = yield* Ref.get(ref);
  return { providers: [...providers] };
});

const saveUsage = Effect.gen(function* () {
  const ref = yield* getState;
  const { checkedAt, providers } = yield* Ref.get(ref);
  yield* host.storage
    .set("usage", { checkedAt, providers: providers.map(({ enabled: _, ...provider }) => provider) })
    .pipe(Effect.catchTag("HostError", (error) => logMessage(`saving usage failed: ${error.message}`)));
});

const saveDisabled = (providers: readonly Provider[]) =>
  host.storage
    .set(
      "disabled",
      providers.filter((provider) => !provider.enabled).map((provider) => provider.id),
    )
    .pipe(Effect.catchTag("HostError", (error) => logMessage(`saving disabled failed: ${error.message}`)));

const collect = ({ id, name, collect: run }: Collector) =>
  run.pipe(
    Effect.tapError((problem) => logMessage(`${name}: ${problem.message}`)),
    Effect.match({
      onSuccess: (usage) => (provider: Provider): Provider => ({ ...provider, ...usage, fetchedAt: Date.now(), problem: null }),
      onFailure: (problem) => (provider: Provider): Provider => ({ ...provider, problem }),
    }),
    Effect.flatMap((update) =>
      Effect.gen(function* () {
        const ref = yield* getState;
        const { providers } = yield* Ref.updateAndGet(ref, (state) => ({
          ...state,
          providers: state.providers.map((provider) => (provider.id === id ? update(provider) : provider)),
        }));
        yield* publishProviders(providers, name);
      }),
    ),
  );

const refresh = Effect.gen(function* () {
  const ref = yield* getState;
  const gate = yield* Deferred.make<void>();
  const now = Date.now();
  const claim = yield* Ref.modify(ref, (state): readonly [RefreshClaim, ServiceState] => {
    if (state.refresh._tag === "InFlight") {
      return [{ kind: "join", gate: state.refresh.gate }, state];
    }
    const targets = collectors.filter(({ id }) => isProviderEnabled(state.providers, id) && !isProviderBackingOff(state.providers, id, now));
    return [{ kind: "run", targets }, { ...state, checkedAt: now, refresh: { _tag: "InFlight", gate } }];
  });
  if (claim.kind === "join") return yield* Deferred.await(claim.gate);
  yield* Effect.forEach(claim.targets, collect, { concurrency: "unbounded", discard: true }).pipe(
    Effect.andThen(saveUsage),
    Effect.ensuring(
      Ref.update(ref, (state): ServiceState => (state.refresh._tag === "InFlight" && state.refresh.gate === gate ? { ...state, refresh: { _tag: "Idle" } } : state)).pipe(
        Effect.andThen(Deferred.succeed(gate, undefined)),
      ),
    ),
  );
});

const setEnabled = (id: string, change: boolean | "toggle") =>
  Effect.gen(function* () {
    const collector = collectors.find((each) => each.id === id);
    if (!collector) return yield* Effect.fail(new Error(`Unknown provider ${id}; use one of ${providerIds.join(", ")}`));
    const ref = yield* getState;
    const now = Date.now();
    const { providers, shouldCollect } = yield* Ref.modify(ref, (state) => {
      const current = state.providers.find((provider) => provider.id === collector.id);
      const nextEnabled = change === "toggle" ? !(current?.enabled ?? true) : change;
      const providers = state.providers.map((provider) => (provider.id === collector.id ? { ...provider, enabled: nextEnabled } : provider));
      const shouldCollect = nextEnabled && !isProviderBackingOff(providers, collector.id, now);
      return [{ providers, shouldCollect }, { ...state, providers }];
    });
    yield* saveDisabled(providers);
    yield* publishProviders(providers, collector.name);
    if (shouldCollect) {
      const task = collect(collector).pipe(Effect.andThen(saveUsage));
      yield* pluginScope !== null ? Effect.forkIn(task, pluginScope) : Effect.forkDetach(task);
    }
    return { providers: [...providers] };
  });

const poll = Effect.gen(function* () {
  const ref = yield* getState;
  const { checkedAt } = yield* Ref.get(ref);
  const wait = checkedAt + period - Date.now();
  if (wait > 0) yield* Effect.sleep(wait);
  else yield* refresh;
}).pipe(Effect.forever);

export default {
  effect: Effect.gen(function* () {
    const scope = yield* Effect.scope;
    pluginScope = scope;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (pluginScope === scope) pluginScope = null;
      }),
    );
    const ref = yield* getState;
    const { providers } = yield* Ref.get(ref);
    yield* publishProviders(providers);
    yield* topic("session").pipe(
      Stream.map((session) => session.locked),
      Stream.changes,
      Stream.switchMap((locked) => (locked ? Stream.empty : Stream.fromEffect(poll))),
      Stream.runDrain,
    );
  }),

  methods: {
    enable: (id: string) => setEnabled(id, true),
    disable: (id: string) => setEnabled(id, false),
    toggle: (id: string) => setEnabled(id, "toggle"),
    refresh: () => refresh.pipe(Effect.andThen(currentTopic)),
    refreshIfStale: () =>
      Effect.gen(function* () {
        const ref = yield* getState;
        const { checkedAt } = yield* Ref.get(ref);
        if (Date.now() - checkedAt >= staleAfter) yield* refresh;
        return yield* currentTopic;
      }),
    state: () => currentTopic,
  },
} satisfies Gary.Service;
