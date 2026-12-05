/**
 * Independent LLM / image / video provider registries (P2).
 *
 * Resolution priority (never silently switches to a paid provider or uses
 * another user's credentials):
 *   1. The authenticated user's personal API configuration.
 *   2. Global API configuration from the server environment (Vercel ENV).
 *   3. Built-in application defaults (OpenCode gateway for LLM, the shared
 *      MacBook media engine for image + video).
 *
 * This module only ever carries a `apiKeyConfigured` boolean — never key
 * material — so resolved configs are safe to send to the browser, log, or
 * include in SSE events.
 */

export type ProviderKind = "llm" | "image" | "video";
export type ProviderSource = "user" | "global" | "default";

export type ProviderEntry = {
  id: string;
  kind: ProviderKind;
  label: string;
  /** Where inference actually runs. */
  runtime: "gateway" | "local-mac" | "cloud";
  /** Default model id when none is configured. */
  modelId?: string;
  /** Server env var holding the base URL (never a key). */
  baseUrlEnv?: string;
  /** How available models are discovered, when supported. */
  discovery?: string;
  /** Paid per-call provider — never auto-selected without explicit config. */
  paid?: boolean;
  notes?: string;
};

export const PROVIDER_REGISTRY: ProviderEntry[] = [
  {
    id: "opencode-gateway",
    kind: "llm",
    label: "OpenCode CLI dev gateway",
    runtime: "gateway",
    baseUrlEnv: "OPENCODE_BASE_URL",
    discovery: "GET /api/model — zero-cost models only",
    notes:
      "Built-in default. Free models only; identical gateway serves every user, so no per-user key is involved.",
  },
  {
    id: "mac-flux",
    kind: "image",
    label: "MacBook FLUX image engine",
    runtime: "local-mac",
    modelId: "flux2-klein-4b-mflux-q8",
    baseUrlEnv: "MEDIA_API_BASE_URL",
    discovery: "GET /v1/models on the Mac media API",
  },
  {
    id: "mac-ltx",
    kind: "video",
    label: "MacBook LTX video engine",
    runtime: "local-mac",
    modelId: "ltx-2.5-q4",
    baseUrlEnv: "MEDIA_API_BASE_URL",
    discovery: "GET /v1/models on the Mac media API",
    notes: "Built-in default video provider.",
  },
  {
    id: "mac-h3",
    kind: "video",
    label: "Phosphene Hailuo H3",
    runtime: "local-mac",
    modelId: "hailuo-h3-q8",
    baseUrlEnv: "PHOSPHENE_API_BASE_URL",
    discovery: "Phosphene /agents/info + /oneshot/options (loopback only)",
    notes: "Optional per-scene alternative to LTX; never auto-selected.",
  },
  {
    id: "dashscope",
    kind: "video",
    label: "DashScope / QwenCloud",
    runtime: "cloud",
    baseUrlEnv: "DASHSCOPE_BASE_URL",
    paid: true,
    notes: "Cloud fallback adapters live in providers/dashscope*.ts.",
  },
  {
    id: "dashscope-image",
    kind: "image",
    label: "DashScope image",
    runtime: "cloud",
    paid: true,
  },
  {
    id: "genmagic",
    kind: "video",
    label: "GenMagic",
    runtime: "cloud",
    paid: true,
  },
];

export function getProvider(id: string): ProviderEntry | undefined {
  return PROVIDER_REGISTRY.find((entry) => entry.id === id);
}

export function listProviders(kind: ProviderKind): ProviderEntry[] {
  return PROVIDER_REGISTRY.filter((entry) => entry.kind === kind);
}

export const BUILT_IN_DEFAULTS: Record<ProviderKind, string> = {
  llm: "opencode-gateway",
  image: "mac-flux",
  video: "mac-ltx",
};

export type ProviderConfigCandidate = {
  providerId?: string;
  modelId?: string;
  baseUrl?: string;
  apiKeyConfigured?: boolean;
} | null | undefined;

export type ResolvedProviderConfig = {
  kind: ProviderKind;
  providerId: string;
  modelId?: string;
  baseUrl?: string;
  apiKeyConfigured: boolean;
  /** Which tier supplied the winning configuration. */
  source: ProviderSource;
};

/**
 * Resolve the effective provider config for a kind:
 * user personal config → global server env config → built-in default.
 * Unknown provider ids are ignored (fail closed to the next tier) rather
 * than trusted, and paid providers are only ever returned when a tier
 * explicitly configured them with a key.
 */
export function resolveProviderConfig(
  kind: ProviderKind,
  tiers: {
    user?: ProviderConfigCandidate;
    global?: ProviderConfigCandidate;
  } = {},
): ResolvedProviderConfig {
  const fallback = getProvider(BUILT_IN_DEFAULTS[kind])!;
  for (const [source, candidate] of [
    ["user", tiers.user],
    ["global", tiers.global],
  ] as const) {
    if (!candidate?.providerId) continue;
    const entry = getProvider(candidate.providerId);
    if (!entry || entry.kind !== kind) continue;
    if (entry.paid && !candidate.apiKeyConfigured) continue;
    return {
      kind,
      providerId: entry.id,
      modelId: candidate.modelId ?? entry.modelId,
      baseUrl: candidate.baseUrl,
      apiKeyConfigured: candidate.apiKeyConfigured === true,
      source,
    };
  }
  return {
    kind,
    providerId: fallback.id,
    modelId: fallback.modelId,
    apiKeyConfigured: false,
    source: "default",
  };
}
