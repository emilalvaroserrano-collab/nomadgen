import {
  extractCompletedAngles,
  extractSelectedConcept,
  parseCreativeStrategy,
  type CreativeStrategy,
  type StrategyBrief,
  type StrategyErrorCode,
  type StrategyMetrics,
  type StrategyModel,
  type StrategyModelCatalog,
  type StrategyModelRef,
  type StrategyStreamEvent,
} from "../creative-strategy.ts";

/**
 * Authenticated client for the remote `opencode-cli-dev` gateway.
 *
 * Server-only: reads OPENCODE_* credentials from the environment. Never import
 * this from a browser component and never put a credential in an error, log, or
 * streamed event.
 *
 * The gateway API is OpenCode v2: create a session, subscribe to `/api/event`
 * (SSE), then POST the prompt. Generation is asynchronous; text arrives as
 * `session.text.delta` events scoped by session ID and assistant message ID.
 */

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_INACTIVITY_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_EXECUTION_MS = 180_000;
const MAX_MODEL_ATTEMPTS = 3;

export type UpstreamErrorDetails = {
  message: string;
  status?: number;
  type?: string;
  retryAfterMs?: number;
};

export type OpenCodeConfig = {
  baseUrl: string;
  username: string;
  password: string;
  agent: string;
  defaultModel: StrategyModelRef;
};

export type OpenCodeAgentInfo = {
  id: string;
  name?: string;
  model?: StrategyModelRef;
};

export type OpenCodeModelInfo = {
  id: string;
  modelID?: string;
  providerID: string;
  name: string;
  type?: string;
  status?: string;
  enabled?: boolean;
  cost?: { input?: number; output?: number }[];
  variants?: { id: string }[];
};

export class OpenCodeError extends Error {
  readonly code: StrategyErrorCode;
  readonly upstream?: UpstreamErrorDetails;

  constructor(
    code: StrategyErrorCode,
    message: string,
    upstream?: UpstreamErrorDetails,
  ) {
    super(message);
    this.name = "OpenCodeError";
    this.code = code;
    this.upstream = upstream;
  }
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
}

export function openCodeConfig(
  env: NodeJS.ProcessEnv = process.env,
): OpenCodeConfig {
  const baseUrl = (env.OPENCODE_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const username = (env.OPENCODE_USERNAME ?? "opencode").trim();
  const password = env.OPENCODE_SERVER_PASSWORD ?? "";
  if (!baseUrl || !password) {
    throw new OpenCodeError(
      "AUTHENTICATION_FAILED",
      "opencode-cli-dev is not configured. Set OPENCODE_BASE_URL and OPENCODE_SERVER_PASSWORD on the server.",
    );
  }
  return {
    baseUrl,
    username,
    password,
    agent: (env.OPENCODE_AGENT ?? "nomadguard-strategy").trim(),
    defaultModel: {
      providerID: (env.OPENCODE_PROVIDER_ID ?? "openrouter").trim(),
      id: (env.OPENCODE_MODEL_ID ?? "openrouter/free").trim(),
    },
  };
}

function authorization(config: OpenCodeConfig): string {
  return `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`;
}

/**
 * Cloudflare Access service-token headers, when the gateway sits behind a
 * Cloudflare Tunnel + Access policy. Server env only; absent locally.
 */
function cfAccessHeaders(): Record<string, string> {
  const id = process.env.CF_ACCESS_CLIENT_ID?.trim();
  const secret = process.env.CF_ACCESS_CLIENT_SECRET?.trim();
  if (!id || !secret) return {};
  return {
    "CF-Access-Client-Id": id,
    "CF-Access-Client-Secret": secret,
  };
}

function errorFromStatus(
  status: number,
  body: string,
  path: string,
): OpenCodeError {
  let detail = body.slice(0, 300);
  let type: string | undefined;
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string; type?: string } | string;
    };
    const error = parsed.error;
    if (typeof error === "string") detail = error;
    else if (error?.message) {
      detail = error.message;
      type = error.type;
    } else if (error?.type) {
      detail = error.type;
      type = error.type;
    }
  } catch {
    // keep the truncated raw body
  }
  const message = `${path} failed (${status})${detail ? `: ${detail}` : ""}`;
  const upstream = { message: detail, status, ...(type ? { type } : {}) };
  if (status === 401 || status === 403)
    return new OpenCodeError("AUTHENTICATION_FAILED", message, upstream);
  if (status === 404)
    return new OpenCodeError("MODEL_UNAVAILABLE", message, upstream);
  if (status === 429)
    return new OpenCodeError("RATE_LIMITED", message, upstream);
  if (status === 503)
    return new OpenCodeError("CONNECTION_FAILED", message, upstream);
  return new OpenCodeError("GENERATION_FAILED", message, upstream);
}

function isAbort(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

async function request<T>(
  config: OpenCodeConfig,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const timeout = AbortSignal.timeout(
    options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
  );
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers: {
        authorization: authorization(config),
        ...cfAccessHeaders(),
        ...(options.body === undefined
          ? {}
          : { "content-type": "application/json" }),
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      signal,
    });
  } catch (error) {
    if (options.signal?.aborted)
      throw new OpenCodeError("CANCELLED", "Generation was cancelled.");
    if (isAbort(error))
      throw new OpenCodeError(
        "CONNECTION_FAILED",
        `opencode-cli-dev did not answer ${path} in time.`,
      );
    throw new OpenCodeError(
      "CONNECTION_FAILED",
      `Could not reach opencode-cli-dev at ${path}.`,
    );
  }
  const text = await response.text();
  if (!response.ok) throw errorFromStatus(response.status, text, path);
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function checkConnectivity(
  config: OpenCodeConfig,
): Promise<{ version: string; hostname: string }> {
  const info = await request<{ version?: string; hostname?: string }>(
    config,
    "/api/info",
    { timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS },
  );
  return {
    version: info.version ?? "unknown",
    hostname: info.hostname ?? "unknown",
  };
}

export async function validateAgent(
  config: OpenCodeConfig,
): Promise<OpenCodeAgentInfo[]> {
  const payload = await request<{ data?: OpenCodeAgentInfo[] }>(
    config,
    "/api/agent",
    {
      timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
    },
  );
  const agents = payload.data ?? [];
  if (!agents.some((agent) => agent.id === config.agent)) {
    throw new OpenCodeError(
      "MODEL_UNAVAILABLE",
      `The ${config.agent} agent is not registered on opencode-cli-dev.`,
    );
  }
  return agents;
}

export function resolveAgentForModel(
  agents: OpenCodeAgentInfo[],
  configuredAgent: string,
  requested: StrategyModelRef,
): { agent: string; includeStrategyInstructions: boolean } {
  const configured = agents.find((agent) => agent.id === configuredAgent);
  if (!configured?.model || sameModel(configured.model, requested)) {
    return { agent: configuredAgent, includeStrategyInstructions: false };
  }
  const build = agents.find(
    (agent) =>
      agent.id === "build" &&
      (!agent.model || sameModel(agent.model, requested)),
  );
  if (!build) {
    throw new OpenCodeError(
      "MODEL_UNAVAILABLE",
      `The ${configuredAgent} agent pins a different model, and no compatible build agent is available.`,
    );
  }
  return { agent: build.id, includeStrategyInstructions: true };
}

function sameModel(left: StrategyModelRef, right: StrategyModelRef): boolean {
  return (
    left.providerID === right.providerID &&
    left.id === right.id &&
    left.variant === right.variant
  );
}

/**
 * Non-streaming text utility. The Creative Strategy path uses a session + SSE
 * instead so text can stream; this covers short complete-answer callers.
 */
export async function generateText(
  config: OpenCodeConfig,
  prompt: string,
  options: { model?: StrategyModelRef; signal?: AbortSignal } = {},
): Promise<string> {
  const payload = await request<{ data: { text: string } }>(
    config,
    "/api/experimental/generate/text",
    {
      method: "POST",
      body: { prompt, ...(options.model ? { model: options.model } : {}) },
      signal: options.signal,
      timeoutMs: 120_000,
    },
  );
  if (!payload.data?.text)
    throw new OpenCodeError(
      "GENERATION_FAILED",
      "The gateway returned no text.",
    );
  return payload.data.text;
}

// ---------------------------------------------------------------------------
// Model discovery
// ---------------------------------------------------------------------------

type CatalogCache = { at: number; catalog: StrategyModelCatalog };

let catalogCache: CatalogCache | null = null;

function cacheTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInt(env.AI_MODEL_CACHE_TTL_SECONDS, 300) * 1000;
}

/**
 * A free chat model has zero input AND output cost on every pricing tier.
 * The `free` keyword is never trusted on its own, and auto-routers that could
 * dispatch to a paid model are excluded even when their listed price is zero.
 */
export function isFreeChatModel(model: OpenCodeModelInfo): boolean {
  if (model.type !== "chat") return false;
  if (model.enabled === false) return false;
  if (model.status === "deprecated") return false;
  if (model.providerID !== "opencode" && model.providerID !== "openrouter")
    return false;
  if (!Array.isArray(model.cost) || model.cost.length === 0) return false;
  if (!model.cost.every((tier) => tier.input === 0 && tier.output === 0))
    return false;
  const id = (model.id ?? model.modelID ?? "").toLowerCase();
  return !/(^|\/)auto$/.test(id);
}

export function toStrategyModels(
  models: OpenCodeModelInfo[],
): StrategyModelCatalog["groups"] {
  const groups = new Map<string, StrategyModel[]>();
  for (const model of models) {
    if (!isFreeChatModel(model)) continue;
    const id = model.id ?? model.modelID;
    if (!id) continue;
    const group = groups.get(model.providerID) ?? [];
    group.push({
      id,
      providerID: model.providerID,
      name: model.name || id,
      variants: (model.variants ?? []).map((variant) => variant.id),
      status: model.status,
    });
    groups.set(model.providerID, group);
  }
  const labels: Record<string, string> = {
    opencode: "OpenCode Free",
    openrouter: "OpenRouter Free",
  };
  return [...groups.entries()]
    .map(([providerID, list]) => ({
      providerID,
      label: labels[providerID] ?? providerID,
      models: list.sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.providerID.localeCompare(b.providerID));
}

export async function discoverStrategyModels(
  config: OpenCodeConfig,
  options: { force?: boolean; signal?: AbortSignal } = {},
): Promise<StrategyModelCatalog> {
  const ttlMs = cacheTtlMs();
  if (!options.force && catalogCache && Date.now() - catalogCache.at < ttlMs) {
    return { ...catalogCache.catalog, cached: true };
  }
  const payload = await request<{ data?: OpenCodeModelInfo[] }>(
    config,
    "/api/model",
    {
      signal: options.signal,
      timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
    },
  );
  const catalog: StrategyModelCatalog = {
    groups: toStrategyModels(payload.data ?? []),
    fetchedAt: Date.now(),
    cached: false,
    ttlSeconds: Math.round(ttlMs / 1000),
  };
  catalogCache = { at: Date.now(), catalog };
  return catalog;
}

export function clearModelCache(): void {
  catalogCache = null;
}

// ---------------------------------------------------------------------------
// Availability, latency and cooldown tracking (process-local)
// ---------------------------------------------------------------------------

type ModelStat = {
  attempts: number;
  successes: number;
  failures: number;
  firstTextMs: number[];
  totalMs: number[];
  cooldownUntil: number;
  lastError?: string;
};

const modelStats = new Map<string, ModelStat>();

export function modelKey(model: { providerID: string; id: string }): string {
  return `${model.providerID}/${model.id}`;
}

function statFor(key: string): ModelStat {
  const existing = modelStats.get(key);
  if (existing) return existing;
  const created: ModelStat = {
    attempts: 0,
    successes: 0,
    failures: 0,
    firstTextMs: [],
    totalMs: [],
    cooldownUntil: 0,
  };
  modelStats.set(key, created);
  return created;
}

function recordSuccess(key: string, metrics: StrategyMetrics): void {
  const stat = statFor(key);
  stat.attempts += 1;
  stat.successes += 1;
  stat.cooldownUntil = 0;
  if (metrics.firstTextMs !== undefined)
    stat.firstTextMs.push(metrics.firstTextMs);
  if (metrics.totalMs !== undefined) stat.totalMs.push(metrics.totalMs);
}

function recordFailure(
  key: string,
  code: StrategyErrorCode,
  message: string,
): void {
  const stat = statFor(key);
  stat.attempts += 1;
  stat.failures += 1;
  stat.lastError = message;
  const cooldown =
    code === "RATE_LIMITED"
      ? 60_000
      : code === "CONNECTION_FAILED"
        ? 20_000
        : 10_000;
  stat.cooldownUntil = Date.now() + cooldown;
}

export function modelStatsSnapshot(): Record<
  string,
  Omit<ModelStat, "cooldownUntil"> & { coolingDown: boolean }
> {
  const snapshot: Record<
    string,
    Omit<ModelStat, "cooldownUntil"> & { coolingDown: boolean }
  > = {};
  for (const [key, stat] of modelStats) {
    const { cooldownUntil, ...rest } = stat;
    snapshot[key] = { ...rest, coolingDown: cooldownUntil > Date.now() };
  }
  return snapshot;
}

export function resetModelStats(): void {
  modelStats.clear();
}

function average(values: number[]): number | undefined {
  return values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : undefined;
}

/** Lower is better: failures and cooldowns disqualify, then measured TTFT. */
function modelScore(model: StrategyModel): number {
  const stat = modelStats.get(modelKey(model));
  // Unknown models are a gamble: keep them behind a model that already answered.
  if (!stat) return 10_000;
  if (stat.cooldownUntil > Date.now()) return Number.POSITIVE_INFINITY;
  if (stat.successes === 0 && stat.failures > 0) return 1_000_000;
  const ttft = average(stat.firstTextMs) ?? 30_000;
  const total = average(stat.totalMs) ?? 60_000;
  return ttft + total * 0.1 - stat.successes * 60_000;
}

export function resolveStrategyModel(
  catalog: StrategyModelCatalog,
  requested: StrategyModelRef | null,
  attempted: Set<string>,
  config: OpenCodeConfig,
): { model: StrategyModel; variant?: string } | null {
  const all = catalog.groups.flatMap((group) => group.models);
  if (requested) {
    const match = all.find(
      (model) =>
        model.providerID === requested.providerID && model.id === requested.id,
    );
    if (!match) return null;
    return { model: match, variant: requested.variant };
  }
  const available = all.filter((model) => !attempted.has(modelKey(model)));
  if (!available.length) return null;
  const preferred = available.find(
    (model) => modelKey(model) === modelKey(config.defaultModel),
  );
  const model =
    preferred ??
    [...available].sort(
      (a, b) => modelScore(a) - modelScore(b) || a.name.localeCompare(b.name),
    )[0];
  const variant = ["minimal", "none", "low"].find((candidate) =>
    model.variants.includes(candidate),
  );
  return { model, variant };
}

// ---------------------------------------------------------------------------
// SSE parsing
// ---------------------------------------------------------------------------

export type SseEvent = { event?: string; data: string; id?: string };

/**
 * Incremental SSE parser. Feed arbitrary network chunks; complete events are
 * dispatched on blank lines. Handles CRLF split across chunks, multiline
 * `data:` fields, comments and `event:`/`id:` fields.
 */
export function createSseParser(
  onEvent: (event: SseEvent) => void,
): (chunk: string) => void {
  let buffer = "";
  let data: string[] = [];
  let event: string | undefined;
  let id: string | undefined;

  function dispatch(): void {
    if (data.length) onEvent({ event, data: data.join("\n"), id });
    data = [];
    event = undefined;
    id = undefined;
  }

  function line(raw: string): void {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (text === "") {
      dispatch();
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") data.push(value);
    else if (field === "event") event = value;
    else if (field === "id") id = value;
  }

  return (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      line(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  };
}

export type OpenCodeServerEvent = {
  type: string;
  data?: Record<string, unknown> & {
    sessionID?: string;
    assistantMessageID?: string;
    delta?: string;
    error?: {
      message?: string;
      type?: string;
      status?: number;
      retryAfterMs?: number;
    };
    status?: number;
    tokens?: { input?: number; output?: number; reasoning?: number };
    cost?: number;
  };
};

type EventSubscription = {
  ready: Promise<void>;
  done: Promise<void>;
  close: () => void;
};

function subscribeEvents(
  config: OpenCodeConfig,
  options: {
    signal: AbortSignal;
    onEvent: (event: OpenCodeServerEvent) => void;
  },
): EventSubscription {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal.addEventListener("abort", abort, { once: true });

  let markReady: () => void = () => {};
  let failReady: (error: unknown) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    markReady = resolve;
    failReady = reject;
  });
  // Avoid an unhandled rejection when the caller cancels before connecting.
  ready.catch(() => undefined);

  const done = (async () => {
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl}/api/event`, {
        headers: {
          authorization: authorization(config),
          ...cfAccessHeaders(),
          accept: "text/event-stream",
        },
        signal: controller.signal,
      });
    } catch (error) {
      if (options.signal.aborted)
        throw new OpenCodeError("CANCELLED", "Generation was cancelled.");
      failReady(
        new OpenCodeError(
          "CONNECTION_FAILED",
          "Could not open the opencode-cli-dev event stream.",
        ),
      );
      throw error;
    }
    if (!response.ok || !response.body) {
      failReady(
        errorFromStatus(
          response.status,
          await response.text().catch(() => ""),
          "/api/event",
        ),
      );
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parse = createSseParser((event) => {
      let payload: OpenCodeServerEvent;
      try {
        payload = JSON.parse(event.data) as OpenCodeServerEvent;
      } catch {
        return;
      }
      if (payload.type === "server.connected") markReady();
      options.onEvent(payload);
    });
    try {
      while (true) {
        const { done: finished, value } = await reader.read();
        if (finished) break;
        parse(decoder.decode(value, { stream: true }));
      }
    } catch (error) {
      if (options.signal.aborted) return;
      failReady(
        new OpenCodeError(
          "CONNECTION_FAILED",
          "The opencode-cli-dev event stream ended unexpectedly.",
        ),
      );
      throw error;
    } finally {
      options.signal.removeEventListener("abort", abort);
      void reader.cancel().catch(() => undefined);
    }
  })();
  done.catch(() => undefined);

  return {
    ready,
    done,
    close: () => controller.abort(),
  };
}

// ---------------------------------------------------------------------------
// Strategy generation
// ---------------------------------------------------------------------------

export type StreamStrategyOptions = {
  brief: StrategyBrief;
  model: StrategyModelRef | null;
  signal?: AbortSignal;
  emit: (event: StrategyStreamEvent) => void;
};

function at(): number {
  return Date.now();
}

const CREATIVE_STRATEGY_INSTRUCTIONS = `# CREATIVE STRATEGY

You are a senior creative advertising strategist.

Analyze the user's marketing brief and generate exactly three different creative advertising angles. Each angle must include name, target_emotion, hook, concept, and cta. The three angles must use genuinely different creative approaches and emotional positioning.

Automatically select the strongest concept. Briefly explain why it was selected, the audience insight it is based on, and why it may perform well as a social advertisement.

Prioritize good creative judgment. Do not overcomplicate the strategy. Keep explanations concise. Make hooks engaging and visually achievable. Ground all concepts in the marketing brief. Do not invent insurance coverage, pricing, guarantees, statistics, or product features. Do not generate storyboards or production prompts. Return valid JSON only, with no markdown fences or introductory commentary.

Return this shape:
{
  "angles": [
    { "name": "", "target_emotion": "", "hook": "", "concept": "", "cta": "" },
    { "name": "", "target_emotion": "", "hook": "", "concept": "", "cta": "" },
    { "name": "", "target_emotion": "", "hook": "", "concept": "", "cta": "" }
  ],
  "selected_concept": {
    "name": "",
    "selection_reason": "",
    "audience_insight": "",
    "why_it_may_perform_well": ""
  }
}

The selected concept name must exactly match one of the three generated angles.`;

function briefPrompt(
  brief: StrategyBrief,
  includeStrategyInstructions: boolean,
): string {
  const instructions = includeStrategyInstructions
    ? `${CREATIVE_STRATEGY_INSTRUCTIONS}\n\n`
    : "";
  return `${instructions}Marketing brief:\n${JSON.stringify(brief, null, 2)}\n\nReturn the Creative Strategy JSON now.`;
}

function sessionModel(
  model: StrategyModel,
  variant?: string,
): StrategyModelRef {
  return {
    providerID: model.providerID,
    id: model.id,
    ...(variant ? { variant } : {}),
  };
}

export function eventError(event: OpenCodeServerEvent): OpenCodeError {
  const error = event.data?.error;
  const message =
    error?.message ?? error?.type ?? "The model execution failed.";
  const status = error?.status ?? event.data?.status;
  const upstream = {
    message,
    ...(typeof status === "number" ? { status } : {}),
    ...(error?.type ? { type: error.type } : {}),
    ...(typeof error?.retryAfterMs === "number"
      ? { retryAfterMs: error.retryAfterMs }
      : {}),
  };
  if (status === 429 || /limit|quota|rate/i.test(message))
    return new OpenCodeError("RATE_LIMITED", message, upstream);
  if (status === 401 || status === 403)
    return new OpenCodeError("AUTHENTICATION_FAILED", message, upstream);
  return new OpenCodeError("GENERATION_FAILED", message, upstream);
}

type AttemptResult = { strategy: CreativeStrategy; metrics: StrategyMetrics };

async function runAttempt(options: {
  config: OpenCodeConfig;
  model: StrategyModel;
  variant?: string;
  brief: StrategyBrief;
  includeStrategyInstructions: boolean;
  emit: (event: StrategyStreamEvent) => void;
  signal?: AbortSignal;
  startedAt: number;
  connectMs?: number;
}): Promise<AttemptResult> {
  const {
    config,
    model,
    variant,
    brief,
    includeStrategyInstructions,
    emit,
    signal,
    startedAt,
  } = options;
  const metrics: StrategyMetrics = {
    model: model.id,
    provider: model.providerID,
    agent: config.agent,
    ...(variant ? { variant } : {}),
  };
  if (options.connectMs !== undefined) metrics.connectMs = options.connectMs;
  const elapsed = () => Date.now() - startedAt;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let sessionID: string | undefined;
  let subscription: EventSubscription | undefined;
  let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;

  try {
    emit({
      type: "meta",
      model: model.id,
      provider: model.providerID,
      agent: config.agent,
      at: at(),
    });
    const session = await request<{ data: { id: string } }>(
      config,
      "/api/session",
      {
        method: "POST",
        body: {
          agent: config.agent,
          model: sessionModel(model, variant),
          title: `NomadGuard strategy ${new Date().toISOString()}`,
        },
        signal: controller.signal,
      },
    );
    sessionID = session.data.id;
    metrics.sessionMs = elapsed();
    emit({ type: "status", state: "SESSION_CREATED", at: at() });

    let currentAssistantID: string | undefined;
    let text = "";
    let reasoningDeltas = 0;
    let angleCount = 0;
    let selectionSent = false;
    let firstText = false;
    let resolveTerminal: (
      value: { ok: true } | { ok: false; error: OpenCodeError },
    ) => void = () => {};
    const finished = new Promise<
      { ok: true } | { ok: false; error: OpenCodeError }
    >((resolve) => {
      resolveTerminal = resolve;
    });

    maxTimer = setTimeout(
      () => {
        resolveTerminal({
          ok: false,
          error: new OpenCodeError(
            "GENERATION_FAILED",
            "The strategy exceeded the maximum execution time.",
          ),
        });
      },
      positiveInt(
        process.env.OPENCODE_MAX_EXECUTION_MS,
        DEFAULT_MAX_EXECUTION_MS,
      ),
    );

    const resetInactivity = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(
        () => {
          resolveTerminal({
            ok: false,
            error: new OpenCodeError(
              "GENERATION_FAILED",
              "The model stopped sending events before finishing.",
            ),
          });
        },
        positiveInt(
          process.env.OPENCODE_INACTIVITY_TIMEOUT_MS,
          DEFAULT_INACTIVITY_TIMEOUT_MS,
        ),
      );
    };
    resetInactivity();

    const handle = (event: OpenCodeServerEvent) => {
      const data = event.data;
      if (!data || data.sessionID !== sessionID) return;
      resetInactivity();
      switch (event.type) {
        case "session.step.started":
          if (
            data.assistantMessageID &&
            data.assistantMessageID !== currentAssistantID
          ) {
            currentAssistantID = data.assistantMessageID;
            text = "";
            angleCount = 0;
            selectionSent = false;
          }
          break;
        case "session.reasoning.delta":
          reasoningDeltas += 1;
          metrics.reasoningDeltas = reasoningDeltas;
          if (reasoningDeltas === 1) emit({ type: "thinking", at: at() });
          break;
        case "session.text.started":
          if (data.assistantMessageID)
            currentAssistantID = data.assistantMessageID;
          emit({ type: "status", state: "STREAMING", at: at() });
          break;
        case "session.text.delta": {
          if (!data.delta) break;
          if (
            currentAssistantID &&
            data.assistantMessageID &&
            data.assistantMessageID !== currentAssistantID
          )
            break;
          text += data.delta;
          if (!firstText) {
            firstText = true;
            metrics.firstTextMs = elapsed();
          }
          emit({ type: "text", delta: data.delta, at: at() });
          for (const { index, angle } of extractCompletedAngles(text)) {
            if (index >= angleCount) {
              angleCount = index + 1;
              emit({ type: "angle", index, angle, at: at() });
            }
          }
          if (!selectionSent) {
            const selection = extractSelectedConcept(text);
            if (selection) {
              selectionSent = true;
              emit({ type: "selection", selection, at: at() });
            }
          }
          break;
        }
        case "session.step.ended":
          if (data.tokens) metrics.tokens = data.tokens;
          if (typeof data.cost === "number") metrics.costUsd = data.cost;
          break;
        case "session.execution.succeeded":
          resolveTerminal({ ok: true });
          break;
        case "session.execution.failed":
          resolveTerminal({ ok: false, error: eventError(event) });
          break;
        case "session.execution.interrupted":
          resolveTerminal({
            ok: false,
            error: new OpenCodeError("CANCELLED", "Generation was cancelled."),
          });
          break;
        default:
          break;
      }
    };

    subscription = subscribeEvents(config, {
      signal: controller.signal,
      onEvent: handle,
    });
    try {
      await Promise.race([
        subscription.ready,
        new Promise((_, reject) => {
          connectTimer = setTimeout(
            () =>
              reject(
                new OpenCodeError(
                  "CONNECTION_FAILED",
                  "The event stream did not connect in time.",
                ),
              ),
            DEFAULT_CONNECT_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (connectTimer) clearTimeout(connectTimer);
    }
    metrics.sseMs = elapsed();
    emit({ type: "status", state: "SSE_CONNECTED", at: at() });

    await request(config, `/api/session/${sessionID}/prompt`, {
      method: "POST",
      body: { text: briefPrompt(brief, includeStrategyInstructions) },
      signal: controller.signal,
    });

    const streamClosed = subscription.done.then(() => {
      throw new OpenCodeError(
        "CONNECTION_FAILED",
        "The event stream closed before the strategy finished.",
      );
    });
    streamClosed.catch(() => undefined);
    const outcome = await Promise.race([finished, streamClosed]);
    if (!outcome.ok) throw outcome.error;

    emit({ type: "status", state: "VALIDATING", at: at() });
    const strategy = parseCreativeStrategy(text);
    metrics.textChars = text.length;
    metrics.totalMs = elapsed();
    return { strategy, metrics };
  } catch (error) {
    if (signal?.aborted || controller.signal.aborted) {
      throw new OpenCodeError("CANCELLED", "Generation was cancelled.");
    }
    if (error instanceof OpenCodeError) throw error;
    if (isAbort(error))
      throw new OpenCodeError(
        "GENERATION_FAILED",
        "The strategy request timed out.",
      );
    throw new OpenCodeError(
      "GENERATION_FAILED",
      error instanceof Error ? error.message : "Strategy generation failed.",
    );
  } finally {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    if (maxTimer) clearTimeout(maxTimer);
    if (connectTimer) clearTimeout(connectTimer);
    signal?.removeEventListener("abort", onAbort);
    subscription?.close();
    if (sessionID) {
      const id = sessionID;
      void request(config, `/api/session/${id}/interrupt`, {
        method: "POST",
        body: {},
        timeoutMs: 5_000,
      })
        .catch(() => undefined)
        .then(() =>
          request(config, `/api/session/${id}`, {
            method: "DELETE",
            timeoutMs: 5_000,
          }),
        )
        .catch(() => undefined);
    }
  }
}

export function resolveNextFreeModel(
  catalog: StrategyModelCatalog,
  preferred: StrategyModelRef | null,
  attempted: Set<string>,
  lastProvider: string | null,
  config: OpenCodeConfig,
): { model: StrategyModel; variant?: string } | null {
  if (preferred && !attempted.has(modelKey(preferred))) {
    const selected = resolveStrategyModel(
      catalog,
      preferred,
      attempted,
      config,
    );
    if (selected) return selected;
  }

  const available = catalog.groups
    .flatMap((group) => group.models)
    .filter((model) => !attempted.has(modelKey(model)));
  if (!available.length) return null;
  const otherProvider = lastProvider
    ? available.filter((model) => model.providerID !== lastProvider)
    : [];
  const pool = otherProvider.length ? otherProvider : available;
  const configured = pool.find(
    (model) => modelKey(model) === modelKey(config.defaultModel),
  );
  const model =
    configured ??
    [...pool].sort(
      (a, b) => modelScore(a) - modelScore(b) || a.name.localeCompare(b.name),
    )[0];
  const variant = ["minimal", "none", "low"].find((candidate) =>
    model.variants.includes(candidate),
  );
  return { model, variant };
}

export function isRetryable(error: OpenCodeError): boolean {
  const upstreamText =
    `${error.upstream?.type ?? ""} ${error.upstream?.message ?? error.message}`.toLowerCase();
  return (
    error.code === "RATE_LIMITED" ||
    error.code === "CONNECTION_FAILED" ||
    error.code === "MODEL_UNAVAILABLE" ||
    error.upstream?.status === 429 ||
    /provider\.free-limit|free.?usage.{0,20}limit|token.{0,30}(limit|exhaust|budget)|context.{0,30}(limit|length|window)|maximum.{0,20}context/i.test(
      upstreamText,
    )
  );
}

export type OpenCodeTextResult = {
  text: string;
  model: string;
  provider: string;
  agent: string;
  variant?: string;
  attempts: number;
};

async function runPromptAttempt(options: {
  config: OpenCodeConfig;
  model: StrategyModel;
  variant?: string;
  prompt: string;
  signal?: AbortSignal;
}): Promise<{ text: string; metrics: StrategyMetrics }> {
  const { config, model, variant, prompt, signal } = options;
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let sessionID: string | undefined;
  let subscription: EventSubscription | undefined;
  let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  const metrics: StrategyMetrics = {
    model: model.id,
    provider: model.providerID,
    agent: config.agent,
    ...(variant ? { variant } : {}),
  };

  try {
    const session = await request<{ data: { id: string } }>(
      config,
      "/api/session",
      {
        method: "POST",
        body: {
          agent: config.agent,
          model: sessionModel(model, variant),
          title: `NomadGuard storyboard ${new Date().toISOString()}`,
        },
        signal: controller.signal,
      },
    );
    sessionID = session.data.id;
    let text = "";
    let resolveTerminal: (
      result: { ok: true } | { ok: false; error: OpenCodeError },
    ) => void = () => {};
    const finished = new Promise<
      { ok: true } | { ok: false; error: OpenCodeError }
    >((resolve) => {
      resolveTerminal = resolve;
    });

    maxTimer = setTimeout(
      () =>
        resolveTerminal({
          ok: false,
          error: new OpenCodeError(
            "GENERATION_FAILED",
            "Storyboard generation exceeded the maximum execution time.",
          ),
        }),
      DEFAULT_MAX_EXECUTION_MS,
    );
    const resetInactivity = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(
        () =>
          resolveTerminal({
            ok: false,
            error: new OpenCodeError(
              "GENERATION_FAILED",
              "The storyboard model stopped sending events before finishing.",
            ),
          }),
        DEFAULT_INACTIVITY_TIMEOUT_MS,
      );
    };
    resetInactivity();

    subscription = subscribeEvents(config, {
      signal: controller.signal,
      onEvent: (event) => {
        const data = event.data;
        if (!data || data.sessionID !== sessionID) return;
        resetInactivity();
        if (event.type === "session.text.delta") text += data.delta ?? "";
        else if (event.type === "session.step.ended") {
          if (data.tokens) metrics.tokens = data.tokens;
          if (typeof data.cost === "number") metrics.costUsd = data.cost;
        } else if (event.type === "session.execution.succeeded") {
          resolveTerminal({ ok: true });
        } else if (event.type === "session.execution.failed") {
          resolveTerminal({ ok: false, error: eventError(event) });
        } else if (event.type === "session.execution.interrupted") {
          resolveTerminal({
            ok: false,
            error: new OpenCodeError("CANCELLED", "Generation was cancelled."),
          });
        }
      },
    });
    try {
      await Promise.race([
        subscription.ready,
        new Promise((_, reject) => {
          connectTimer = setTimeout(
            () =>
              reject(
                new OpenCodeError(
                  "CONNECTION_FAILED",
                  "The event stream did not connect in time.",
                ),
              ),
            DEFAULT_CONNECT_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (connectTimer) clearTimeout(connectTimer);
    }
    await request(config, `/api/session/${sessionID}/prompt`, {
      method: "POST",
      body: { text: prompt },
      signal: controller.signal,
    });

    const streamClosed = subscription.done.then(() => {
      throw new OpenCodeError(
        "CONNECTION_FAILED",
        "The event stream closed before the storyboard finished.",
      );
    });
    streamClosed.catch(() => undefined);
    const outcome = await Promise.race([finished, streamClosed]);
    if (!outcome.ok) throw outcome.error;
    metrics.textChars = text.length;
    metrics.totalMs = elapsed();
    return { text, metrics };
  } catch (error) {
    if (signal?.aborted || controller.signal.aborted) {
      throw new OpenCodeError("CANCELLED", "Generation was cancelled.");
    }
    if (error instanceof OpenCodeError) throw error;
    if (isAbort(error)) {
      throw new OpenCodeError(
        "GENERATION_FAILED",
        "The storyboard request timed out.",
      );
    }
    throw new OpenCodeError(
      "GENERATION_FAILED",
      error instanceof Error ? error.message : "Storyboard generation failed.",
    );
  } finally {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    if (maxTimer) clearTimeout(maxTimer);
    if (connectTimer) clearTimeout(connectTimer);
    signal?.removeEventListener("abort", onAbort);
    subscription?.close();
    if (sessionID) {
      const id = sessionID;
      void request(config, `/api/session/${id}/interrupt`, {
        method: "POST",
        body: {},
        timeoutMs: 5_000,
      })
        .catch(() => undefined)
        .then(() =>
          request(config, `/api/session/${id}`, {
            method: "DELETE",
            timeoutMs: 5_000,
          }),
        )
        .catch(() => undefined);
    }
  }
}

export async function generateOpenCodeText(options: {
  prompt: string;
  preferredModel?: StrategyModelRef | null;
  signal?: AbortSignal;
  singleAttempt?: boolean;
}): Promise<OpenCodeTextResult> {
  const config = openCodeConfig();
  const agents = await validateAgent(config);
  if (!agents.some((agent) => agent.id === "build")) {
    throw new OpenCodeError(
      "MODEL_UNAVAILABLE",
      "The build agent is not registered on opencode-cli-dev.",
    );
  }
  const attempted = new Set<string>();
  let lastProvider: string | null = null;
  let lastError: OpenCodeError | null = null;

  const maxAttempts = options.singleAttempt ? 1 : MAX_MODEL_ATTEMPTS;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw new OpenCodeError("CANCELLED", "Generation was cancelled.");
    }
    const catalog = await discoverStrategyModels(config, {
      force: attempt > 0,
      signal: options.signal,
    });
    const resolved: { model: StrategyModel; variant?: string } | null = options.singleAttempt
      ? resolveStrategyModel(catalog, options.preferredModel ?? null, attempted, config)
      : resolveNextFreeModel(catalog, options.preferredModel ?? null, attempted, lastProvider, config);
    if (!resolved) {
      throw (
        lastError ??
        new OpenCodeError(
          "MODEL_UNAVAILABLE",
          "No free OpenCode or OpenRouter model is available.",
        )
      );
    }

    const key = modelKey(resolved.model);
    attempted.add(key);
    const agentSelection = resolveAgentForModel(
      agents,
      "build",
      sessionModel(resolved.model, resolved.variant),
    );
    const attemptConfig = { ...config, agent: agentSelection.agent };
    try {
      const result = await runPromptAttempt({
        config: attemptConfig,
        model: resolved.model,
        variant: resolved.variant,
        prompt: options.prompt,
        signal: options.signal,
      });
      recordSuccess(key, result.metrics);
      return {
        text: result.text,
        model: resolved.model.id,
        provider: resolved.model.providerID,
        agent: attemptConfig.agent,
        ...(resolved.variant ? { variant: resolved.variant } : {}),
        attempts: attempt + 1,
      };
    } catch (error) {
      const openError =
        error instanceof OpenCodeError
          ? error
          : new OpenCodeError("GENERATION_FAILED", String(error));
      recordFailure(key, openError.code, openError.message);
      lastError = openError;
      lastProvider = resolved.model.providerID;
      if (
        !isRetryable(openError) ||
        attempt + 1 >= maxAttempts ||
        options.signal?.aborted
      ) {
        throw openError;
      }
    }
  }
  throw (
    lastError ??
    new OpenCodeError(
      "MODEL_UNAVAILABLE",
      "No free model completed the storyboard.",
    )
  );
}

/**
 * Run one Creative Strategy generation, with free-model failover.
 *
 * Emits status/meta/text/angle/selection/metrics events as they happen. On
 * success it emits `done`; on failure it emits `error`. It never falls back to
 * a paid model, a local heuristic, or mock text.
 */
export async function streamCreativeStrategy(
  options: StreamStrategyOptions,
): Promise<void> {
  const { emit, signal, brief } = options;
  const startedAt = Date.now();
  const attempted = new Set<string>();
  let lastError: OpenCodeError | null = null;

  try {
    const config = openCodeConfig();
    emit({ type: "status", state: "CONNECTING", at: at() });
    await checkConnectivity(config);
    const agents = await validateAgent(config);
    const connectMs = Date.now() - startedAt;

    const maxAttempts = options.model ? 1 : MAX_MODEL_ATTEMPTS;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (signal?.aborted)
        throw new OpenCodeError("CANCELLED", "Generation was cancelled.");
      const catalog = await discoverStrategyModels(config, {
        force: attempt > 0,
        signal,
      });
      const resolved = resolveStrategyModel(
        catalog,
        options.model,
        attempted,
        config,
      );
      if (!resolved) {
        throw (
          lastError ??
          new OpenCodeError(
            "MODEL_UNAVAILABLE",
            "No free model is available right now.",
          )
        );
      }
      const key = modelKey(resolved.model);
      attempted.add(key);
      const agentSelection = resolveAgentForModel(
        agents,
        config.agent,
        sessionModel(resolved.model, resolved.variant),
      );
      const attemptConfig = { ...config, agent: agentSelection.agent };
      try {
        const { strategy, metrics } = await runAttempt({
          config: attemptConfig,
          model: resolved.model,
          variant: resolved.variant,
          brief,
          includeStrategyInstructions:
            agentSelection.includeStrategyInstructions,
          emit,
          signal,
          startedAt,
          connectMs,
        });
        recordSuccess(key, metrics);
        emit({ type: "metrics", metrics, at: at() });
        emit({ type: "status", state: "STRATEGY_COMPLETED", at: at() });
        emit({ type: "done", strategy, metrics, at: at() });
        return;
      } catch (error) {
        const openError =
          error instanceof OpenCodeError
            ? error
            : new OpenCodeError("GENERATION_FAILED", String(error));
        if (openError.code === "INVALID_OUTPUT") {
          // The model answered; a different model would not make the brief retry safe.
          recordFailure(key, openError.code, openError.message);
          throw openError;
        }
        recordFailure(key, openError.code, openError.message);
        lastError = openError;
        if (
          !isRetryable(openError) ||
          signal?.aborted ||
          attempt + 1 >= maxAttempts
        )
          throw openError;
        emit({
          type: "status",
          state: "CONNECTING",
          detail: `Switching to another free model (${openError.message.slice(0, 160)})`,
          at: at(),
        });
      }
    }
    throw (
      lastError ??
      new OpenCodeError(
        "MODEL_UNAVAILABLE",
        "No free model completed the strategy.",
      )
    );
  } catch (error) {
    if (signal?.aborted) {
      emit({
        type: "error",
        code: "CANCELLED",
        message: "Generation was cancelled.",
        at: at(),
      });
      return;
    }
    const openError =
      error instanceof OpenCodeError
        ? error
        : new OpenCodeError("GENERATION_FAILED", String(error));
    // A schema failure is an output problem, not a transport one.
    const code =
      openError.code === "GENERATION_FAILED" &&
      /JSON|angles|selected concept|distinct/i.test(openError.message)
        ? "INVALID_OUTPUT"
        : openError.code;
    emit({
      type: "error",
      code,
      message: openError.message,
      ...(openError.upstream ? { upstream: openError.upstream } : {}),
      at: at(),
    });
  }
}
