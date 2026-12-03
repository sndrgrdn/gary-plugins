export const providerIds = ["claude", "codex", "grok", "opencode-go"] as const;
export type ProviderId = (typeof providerIds)[number];
export type Window = { label: string; percent: number; resetsAt: number | null; period: number | null };
export type Problem = { kind: "signed-out" | "unavailable" | "rate-limited"; message: string; retryAt?: number };
export type Provider = {
  id: ProviderId;
  name: string;
  enabled: boolean;
  plan: string | null;
  windows: Window[];
  fetchedAt: number | null;
  problem: Problem | null;
};
export type Topic = { providers: Provider[] };
