import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw, Sparkles, Square } from "lucide-react";
import {
  AngleCard,
  StrategySelectionSummary,
} from "@/components/creative-strategy-cards";
import { listStrategyModels } from "@/lib/nomadguard/api";
import type {
  CreativeStrategy,
  StrategyAngle,
  StrategyErrorCode,
  StrategyMetrics,
  StrategyModelCatalog,
  StrategySelection,
  StrategyState,
  StrategyStreamEvent,
} from "@/lib/nomadguard/creative-strategy";
import { ProcessRecovery } from "@/components/process-recovery";
import { DEFAULT_BRIEF } from "@/lib/nomadguard/types";
import { previewPathPrefix } from "@/lib/preview-path-prefix";

/**
 * Live Creative Strategy panel.
 *
 * Talks to the NDJSON route in `src/routes/api/strategy.ts` and renders only
 * what the backend actually sent: no simulated typing, no invented progress.
 * Provider credentials stay on the server.
 */

const STATUS_LABEL: Record<string, string> = {
  IDLE: "Ready",
  CONNECTING: "Connecting to opencode-cli-dev",
  SESSION_CREATED: "Session created",
  SSE_CONNECTED: "Live stream connected",
  THINKING: "Thinking",
  STREAMING: "Writing the creative angles",
  VALIDATING: "Validating the strategy",
  STRATEGY_COMPLETED: "Strategy completed",
  AUTHENTICATION_FAILED: "Authentication failed",
  CONNECTION_FAILED: "Connection failed",
  MODEL_UNAVAILABLE: "No free model available",
  RATE_LIMITED: "Rate limited",
  INVALID_OUTPUT: "The model returned an invalid strategy",
  GENERATION_FAILED: "Generation failed",
  CANCELLED: "Cancelled",
};

function apiPath(path: string): string {
  if (typeof window === "undefined") return path;
  const prefix = previewPathPrefix(
    window.location.hostname,
    window.location.pathname,
  );
  return prefix ? `${prefix}${path}` : path;
}

function formatMs(value?: number): string {
  if (value === undefined) return "—";
  return value < 1000
    ? `${Math.round(value)} ms`
    : `${(value / 1000).toFixed(1)} s`;
}

function briefFor(briefText: string, duration: number, aspectRatio: string) {
  return {
    brand: DEFAULT_BRIEF.brand,
    product:
      "Travel-protection service for frequent travelers (fictional brand)",
    target_audience: "Frequent travelers aged approximately 25-40",
    customer_problem: DEFAULT_BRIEF.customerProblems.join(", "),
    core_message: briefText.trim() || DEFAULT_BRIEF.coreMessage,
    brand_feel: DEFAULT_BRIEF.brandFeel,
    target_platform: DEFAULT_BRIEF.platforms.join(" / "),
    aspect_ratio: aspectRatio,
    duration_seconds: duration,
  };
}

export type StrategyStreamProps = {
  briefText: string;
  duration: number;
  aspectRatio: string;
  autoStart?: boolean;
  onComplete: (
    strategy: CreativeStrategy,
    strategyMetrics: StrategyMetrics,
  ) => void;
  onFailed?: (message: string) => void;
};

export function StrategyStream({
  briefText,
  duration,
  aspectRatio,
  autoStart,
  onComplete,
  onFailed,
}: StrategyStreamProps) {
  const [catalog, setCatalog] = useState<StrategyModelCatalog | null>(null);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [choice, setChoice] = useState("auto");
  const [variantChoice, setVariantChoice] = useState("default");
  const [state, setState] = useState<StrategyState | StrategyErrorCode>("IDLE");
  const [detail, setDetail] = useState<string | null>(null);
  const [meta, setMeta] = useState<{
    model: string;
    provider: string;
    agent: string;
  } | null>(null);
  const [angles, setAngles] = useState<(StrategyAngle | undefined)[]>([]);
  const [selection, setSelection] = useState<StrategySelection | null>(null);
  const [liveText, setLiveText] = useState("");
  const [metrics, setMetrics] = useState<StrategyMetrics | null>(null);
  const [error, setError] = useState<{
    code: StrategyErrorCode;
    message: string;
  } | null>(null);
  const [running, setRunning] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const unmountAbortRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runningRef = useRef(false);
  const completedRef = useRef(false);
  const startedRef = useRef(false);
  const textRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    const node = textRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [liveText]);

  // React StrictMode runs mount → cleanup → mount in development. A synchronous
  // abort in cleanup would cancel the generation started by the first mount;
  // defer it so the remount can clear it, while a real unmount still cancels.
  useEffect(() => {
    if (unmountAbortRef.current) {
      clearTimeout(unmountAbortRef.current);
      unmountAbortRef.current = null;
    }
    return () => {
      unmountAbortRef.current = setTimeout(() => {
        unmountAbortRef.current = null;
        abortRef.current?.abort();
      }, 0);
    };
  }, []);

  const loadCatalog = useCallback(async (refresh: boolean) => {
    setCatalogBusy(true);
    setCatalogError(null);
    try {
      setCatalog(await listStrategyModels({ data: { refresh } }));
    } catch (caught) {
      setCatalogError(
        caught instanceof Error
          ? caught.message
          : "The free model catalog could not be loaded.",
      );
    } finally {
      setCatalogBusy(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  const start = useCallback(
    async (modelChoice: string) => {
      if (runningRef.current) return;
      runningRef.current = true;
      completedRef.current = false;
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setState("CONNECTING");
      setDetail(null);
      setMeta(null);
      setAngles([]);
      setSelection(null);
      setLiveText("");
      setMetrics(null);
      setError(null);

      const apply = (event: StrategyStreamEvent) => {
        switch (event.type) {
          case "status":
            setState(event.state);
            if (event.detail) setDetail(event.detail);
            break;
          case "meta":
            setMeta({
              model: event.model,
              provider: event.provider,
              agent: event.agent,
            });
            break;
          case "thinking":
            setState("THINKING");
            break;
          case "text":
            setLiveText((current) => current + event.delta);
            break;
          case "angle":
            setAngles((current) => {
              const next = [...current];
              next[event.index] = event.angle;
              return next;
            });
            break;
          case "selection":
            setSelection(event.selection);
            break;
          case "metrics":
            setMetrics(event.metrics);
            break;
          case "done":
            if (completedRef.current) break;
            completedRef.current = true;
            setAngles(event.strategy.angles);
            setSelection(event.strategy.selected_concept);
            setMetrics(event.metrics);
            setState("STRATEGY_COMPLETED");
            onComplete(event.strategy, event.metrics);
            break;
          case "error":
            setError({ code: event.code, message: event.message });
            setState(event.code);
            onFailed?.(event.message);
            break;
        }
      };

      try {
        const [providerID, id] = modelChoice.split("::");
        const selectedModel = catalog?.groups
          .flatMap((group) => group.models)
          .find((model) => model.providerID === providerID && model.id === id);
        const variant =
          selectedModel?.variants.length === 1
            ? selectedModel.variants[0]
            : variantChoice === "default"
              ? undefined
              : variantChoice;
        const response = await fetch(apiPath("/api/strategy"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            brief: briefFor(briefText, duration, aspectRatio),
            model:
              modelChoice === "auto"
                ? null
                : { providerID, id, ...(variant ? { variant } : {}) },
          }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          const body = await response.text().catch(() => "");
          throw new Error(
            body.slice(0, 300) ||
              `The strategy service returned ${response.status}.`,
          );
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              apply(JSON.parse(line) as StrategyStreamEvent);
            } catch {
              // A malformed line is skipped; the next complete event still applies.
            }
          }
        }
      } catch (caught) {
        if (controller.signal.aborted) {
          if (!completedRef.current) setState("CANCELLED");
        } else {
          const message =
            caught instanceof Error
              ? caught.message
              : "The strategy request failed.";
          setError({ code: "CONNECTION_FAILED", message });
          setState("CONNECTION_FAILED");
          onFailed?.(message);
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        runningRef.current = false;
        setRunning(false);
      }
    },
    [
      aspectRatio,
      briefText,
      catalog,
      duration,
      onComplete,
      onFailed,
      variantChoice,
    ],
  );

  useEffect(() => {
    if (!autoStart || startedRef.current) return;
    startedRef.current = true;
    void start("auto");
  }, [autoStart, start]);

  const streaming =
    running &&
    (state === "THINKING" ||
      state === "STREAMING" ||
      state === "SSE_CONNECTED" ||
      state === "SESSION_CREATED" ||
      state === "CONNECTING");
  const showAngles =
    angles.length > 0 ||
    streaming ||
    state === "VALIDATING" ||
    state === "STRATEGY_COMPLETED";
  const [selectedProviderID, selectedModelID] = choice.split("::");
  const selectedModel = catalog?.groups
    .flatMap((group) => group.models)
    .find(
      (model) =>
        model.providerID === selectedProviderID && model.id === selectedModelID,
    );
  const statusText = STATUS_LABEL[state] ?? state;
  // Continue re-runs with the chosen model; Restart resets to Auto first.
  // (The gateway session itself is gone once the stream stops, so neither
  // can resume mid-answer — both start a fresh generation.)
  const continueStrategy = () => void start(choice);
  const restartStrategy = () => {
    setChoice("auto");
    setVariantChoice("default");
    void start("auto");
  };

  return (
    <section className="rounded-card border border-line bg-mist p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium tracking-wide text-emerald">
            Creative strategy · Part 1
          </p>
          <h2 className="mt-1 text-xl text-ink sm:text-2xl">
            Three angles, one recommended concept
          </h2>
          <p className="mt-1 text-sm text-muted">
            Generated by the{" "}
            <span className="text-ink">nomadguard-strategy</span> agent on
            opencode-cli-dev. Free models only.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {running ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-paper px-3 text-sm text-ink"
            >
              <Square className="size-3.5" aria-hidden /> Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void start(choice)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-navy px-4 text-sm text-on-navy"
            >
              <Sparkles className="size-4" aria-hidden />{" "}
              {angles.length ? "Retry" : "Generate strategy"}
            </button>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <label className="flex min-h-10 items-center gap-2 rounded-full border border-line bg-paper px-3 text-xs text-muted">
          Model
          <select
            value={choice}
            onChange={(event) => {
              setChoice(event.target.value);
              setVariantChoice("default");
            }}
            disabled={running}
            className="max-w-[16rem] bg-transparent text-sm text-ink outline-none"
          >
            <option value="auto">Auto Select (free models only)</option>
            {catalog?.groups.map((group) => (
              <optgroup key={group.providerID} label={group.label}>
                {group.models.map((model) => (
                  <option
                    key={`${group.providerID}::${model.id}`}
                    value={`${group.providerID}::${model.id}`}
                  >
                    {model.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {selectedModel?.variants.length === 1 && (
          <span className="text-xs text-muted">
            Variant: {selectedModel.variants[0]}
          </span>
        )}
        {selectedModel && selectedModel.variants.length > 1 && (
          <label className="flex min-h-10 items-center gap-2 rounded-full border border-line bg-paper px-3 text-xs text-muted">
            Variant
            <select
              value={variantChoice}
              onChange={(event) => setVariantChoice(event.target.value)}
              disabled={running}
              className="max-w-[12rem] bg-transparent text-sm text-ink outline-none"
            >
              <option value="default">Default</option>
              {selectedModel.variants.map((variant) => (
                <option key={variant} value={variant}>
                  {variant}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          onClick={() => void loadCatalog(true)}
          disabled={catalogBusy || running}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-paper px-3 text-xs text-muted disabled:opacity-60"
        >
          <RefreshCw
            className={`size-3.5 ${catalogBusy ? "animate-spin" : ""}`}
            aria-hidden
          />{" "}
          Refresh models
        </button>
        {meta && (
          <span className="rounded-full bg-paper-deep px-2.5 py-1 text-xs text-muted">
            {meta.provider} · {meta.model}
          </span>
        )}
        {catalog?.cached && (
          <span className="text-xs text-muted">
            catalog cached for {catalog.ttlSeconds}s
          </span>
        )}
      </div>

      {catalogError && (
        <p className="mt-2 text-xs text-danger" role="alert">
          {catalogError}
        </p>
      )}

      <p
        className="mt-3 flex items-center gap-2 text-sm text-ink"
        aria-live="polite"
      >
        {(running || state === "STRATEGY_COMPLETED") &&
        state !== "STRATEGY_COMPLETED" ? (
          <Loader2 className="size-4 animate-spin text-emerald" aria-hidden />
        ) : (
          <span
            className={`size-2 rounded-full ${state === "STRATEGY_COMPLETED" ? "bg-emerald" : error ? "bg-danger" : "bg-muted"}`}
            aria-hidden
          />
        )}
        {statusText}
        {state === "THINKING" && (
          <span className="thinking-dots text-muted" aria-hidden />
        )}
      </p>
      {detail && <p className="mt-1 text-xs text-muted">{detail}</p>}

      {(showAngles || liveText || error) && (
        <div className="mt-4 grid gap-3">
          {showAngles && (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((index) => {
                const angle = angles[index];
                const selected = Boolean(
                  angle && selection?.name === angle.name,
                );
                return angle ? (
                  <AngleCard
                    key={index}
                    angle={angle}
                    index={index}
                    selected={selected}
                  />
                ) : running || state === "VALIDATING" ? (
                  <AngleCard key={index} index={index} />
                ) : null;
              })}
            </div>
          )}

          {selection && <StrategySelectionSummary selection={selection} />}

          {liveText && (
            <div>
              <p className="mb-1 text-xs font-medium text-muted">Live answer</p>
              <pre
                ref={textRef}
                className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-card border border-line bg-paper p-3 font-mono text-xs leading-relaxed text-ink"
              >
                {liveText}
              </pre>
            </div>
          )}

          {error && (
            <div
              className="rounded-card border border-danger/30 bg-paper p-3 text-sm text-danger"
              role="alert"
            >
              <p className="font-medium">
                {error.code.replaceAll("_", " ").toLowerCase()}
              </p>
              <p className="mt-1 break-words">{error.message}</p>
            </div>
          )}
          {!running && (error || state === "CANCELLED") && (
            <ProcessRecovery
              stage="Creative strategy"
              onContinue={continueStrategy}
              onRestart={restartStrategy}
            />
          )}
        </div>
      )}

      {!running &&
        state === "CANCELLED" &&
        !error &&
        !showAngles &&
        !liveText && (
          <div className="mt-4">
            <ProcessRecovery
              stage="Creative strategy"
              onContinue={continueStrategy}
              onRestart={restartStrategy}
            />
          </div>
        )}

      {metrics && (
        <dl className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
          <div className="flex gap-1">
            <dt>First text</dt>
            <dd className="tabular-nums text-ink">
              {formatMs(metrics.firstTextMs)}
            </dd>
          </div>
          <div className="flex gap-1">
            <dt>Total</dt>
            <dd className="tabular-nums text-ink">
              {formatMs(metrics.totalMs)}
            </dd>
          </div>
          {metrics.tokens?.output !== undefined && (
            <div className="flex gap-1">
              <dt>Output tokens</dt>
              <dd className="tabular-nums text-ink">{metrics.tokens.output}</dd>
            </div>
          )}
          {metrics.costUsd !== undefined && (
            <div className="flex gap-1">
              <dt>Cost</dt>
              <dd className="tabular-nums text-ink">
                ${metrics.costUsd.toFixed(4)}
              </dd>
            </div>
          )}
        </dl>
      )}
    </section>
  );
}
