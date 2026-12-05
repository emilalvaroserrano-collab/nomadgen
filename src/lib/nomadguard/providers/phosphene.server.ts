import { setTimeout as delay } from "node:timers/promises";

type PhospheneJob = {
  id: string;
  status?: string;
  error?: string | null;
  output_path?: string | null;
  elapsed_sec?: number | null;
  params?: { engine?: string };
};

type PhospheneState = {
  current?: PhospheneJob | null;
  queue?: PhospheneJob[];
  history?: PhospheneJob[];
  gpu?: { busy?: boolean };
};

type PhospheneOptions = {
  app?: string;
  engines?: { h3?: { available?: boolean; part_seconds?: number } };
};

export type PhospheneInfo = {
  configured: boolean;
  available: boolean;
  part_seconds: number | null;
  gpu_busy: boolean;
  queue_len: number;
  error: string | null;
};

const terminal = new Set(["done", "failed", "cancelled", "stopped", "error"]);

export function normalizePhospheneBaseUrl(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "PHOSPHENE_API_BASE_URL must be an HTTP loopback origin such as http://127.0.0.1:8931.",
    );
  }
  return url.origin;
}

function phospheneBaseUrl() {
  const raw = process.env.PHOSPHENE_API_BASE_URL?.trim();
  if (!raw) return null;
  return normalizePhospheneBaseUrl(raw);
}

async function phospheneRequest(path: string, init: RequestInit = {}) {
  const base = phospheneBaseUrl();
  if (!base) throw new Error("PHOSPHENE_API_BASE_URL is not configured.");
  const headers = new Headers(init.headers);
  const cfId = process.env.CF_ACCESS_CLIENT_ID?.trim();
  const cfSecret = process.env.CF_ACCESS_CLIENT_SECRET?.trim();
  if (cfId && cfSecret) {
    headers.set("CF-Access-Client-Id", cfId);
    headers.set("CF-Access-Client-Secret", cfSecret);
  }
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      ...init,
      headers,
      cache: "no-store",
      redirect: "error",
      signal: init.signal ?? AbortSignal.timeout(15_000),
    });
  } catch (error) {
    // User aborts propagate untouched; everything else is classified so
    // callers/UI can distinguish offline vs timeout vs auth/HTTP failures.
    if (init.signal?.aborted) throw error;
    const timedOut =
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError");
    const detail =
      error instanceof Error ? error.message : "connection failed";
    throw new Error(
      timedOut
        ? `Phosphene timed out at ${path} (${base}) — the app may be busy starting; retry shortly.`
        : `Phosphene unreachable (offline) at ${path} (${base}): ${detail}. Start the Phosphene app to use Hailuo H3; LTX/FLUX generation is unaffected.`,
      { cause: error },
    );
  }
  if (!response.ok) {
    const text = await response.text();
    let message = text;
    try {
      const body = JSON.parse(text) as { error?: unknown };
      if (typeof body.error === "string") message = body.error;
    } catch {
      // Keep the bounded HTTP detail when the server does not return JSON.
    }
    throw new Error(
      `Phosphene API HTTP ${response.status}${message ? ` — ${message.slice(0, 400)}` : ""}`,
    );
  }
  return response;
}

async function phospheneJson<T>(path: string, init?: RequestInit): Promise<T> {
  const text = await (await phospheneRequest(path, init)).text();
  try {
    const clean = text
      .split("")
      .map((character) => {
        const code = character.charCodeAt(0);
        return code <= 8 ||
          code === 11 ||
          code === 12 ||
          (code >= 14 && code <= 31)
          ? " "
          : character;
      })
      .join("");
    return JSON.parse(clean) as T;
  } catch {
    throw new Error("Phosphene returned invalid JSON.");
  }
}

// A network-level fetch failure (nothing listening at the loopback port)
// means Phosphene is not running at all — no job can be active. HTTP errors
// and invalid payloads from a reachable service stay conservative instead.
function isPhospheneNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (
    error instanceof Error &&
    error.message.startsWith("Phosphene unreachable (offline)")
  )
    return true;
  const cause = (error as { cause?: { code?: string } } | null)?.cause;
  return cause?.code === "ECONNREFUSED" || cause?.code === "ENOTFOUND";
}

export async function getPhospheneInfo(): Promise<PhospheneInfo> {
  if (!process.env.PHOSPHENE_API_BASE_URL?.trim()) {
    return {
      configured: false,
      available: false,
      part_seconds: null,
      gpu_busy: false,
      queue_len: 0,
      error: "Set PHOSPHENE_API_BASE_URL to expose Hailuo H3.",
    };
  }
  try {
    const [identity, options, status] = await Promise.all([
      phospheneJson<PhospheneOptions>("/agents/info"),
      phospheneJson<PhospheneOptions>("/oneshot/options"),
      phospheneJson<PhospheneState>("/status"),
    ]);
    if (identity.app !== "phosphene")
      throw new Error("The configured local service is not Phosphene.");
    if (!Array.isArray(status.queue))
      throw new Error("Phosphene did not report its queue state.");
    const partSeconds = options.engines?.h3?.part_seconds;
    const supportsH3 =
      options.engines?.h3?.available === true &&
      typeof partSeconds === "number" &&
      Number.isInteger(partSeconds) &&
      partSeconds >= 3 &&
      partSeconds <= 30;
    return {
      configured: true,
      available: supportsH3,
      part_seconds: supportsH3 ? partSeconds : null,
      gpu_busy: status.gpu?.busy === true || Boolean(status.current),
      queue_len: status.queue.length,
      error:
        supportsH3
          ? null
          : options.engines?.h3?.available
            ? "Phosphene did not advertise a supported Hailuo H3 part duration."
            : "Hailuo H3 is not available in Phosphene.",
    };
  } catch (error) {
    const unreachable = isPhospheneNetworkError(error);
    return {
      configured: true,
      available: false,
      part_seconds: null,
      gpu_busy: !unreachable,
      queue_len: 0,
      error: unreachable
        ? "Phosphene is not reachable at the configured loopback base URL (Hailuo H3 unavailable; local LTX/FLUX generation is unaffected)."
        : error instanceof Error
          ? error.message
          : "Phosphene status is unavailable.",
    };
  }
}

export async function assertPhospheneIdle(signal?: AbortSignal) {
  if (!process.env.PHOSPHENE_API_BASE_URL?.trim()) return;
  let identity: PhospheneOptions;
  let status: PhospheneState;
  try {
    [identity, status] = await Promise.all([
      phospheneJson<PhospheneOptions>("/agents/info", { signal }),
      phospheneJson<PhospheneState>("/status", { signal }),
    ]);
  } catch (error) {
    // Nothing listening on the loopback port: Phosphene is not running, so
    // no Phosphene job can collide with local LTX/FLUX inference. Aborts
    // and HTTP/payload errors from a reachable service still fail closed.
    if (!signal?.aborted && isPhospheneNetworkError(error)) return;
    throw error;
  }
  if (identity.app !== "phosphene" || !Array.isArray(status.queue))
    throw new Error("Cannot verify the Phosphene GPU scheduler.");
  if (status.gpu?.busy || status.current || status.queue.length > 0) {
    const activeId = status.current?.id
      ? ` Active job: ${status.current.id}.`
      : "";
    throw new Error(
      `The Phosphene GPU is busy or queued; no generation job was submitted.${activeId}`,
    );
  }
}

export async function uploadPhospheneImage(
  image: Blob,
  filename: string,
  signal: AbortSignal,
) {
  const form = new FormData();
  form.set("image", image, filename);
  const result = await phospheneJson<{ path?: string }>("/upload", {
    method: "POST",
    body: form,
    signal,
  });
  if (
    typeof result.path !== "string" ||
    !result.path.startsWith("/") ||
    result.path.includes("\0")
  ) {
    throw new Error("Phosphene returned an invalid uploaded image path.");
  }
  return result.path;
}

export function h3JobFields(
  input: { prompt: string; imagePath: string },
  partSeconds: number,
) {
  if (!Number.isInteger(partSeconds) || partSeconds < 3 || partSeconds > 30) {
    throw new RangeError("Phosphene must advertise an H3 part from 3 to 30 seconds.");
  }
  return new URLSearchParams({
    mode: "i2v",
    engine: "h3",
    prompt: input.prompt,
    width: "576",
    height: "1024",
    frames: String(partSeconds * 24 + 1),
    frame_rate: "24",
    h3_quality: "standard",
    h3_length: `${partSeconds}s`,
    image: input.imagePath,
    enhance: "false",
  });
}

export async function startH3Job(input: {
  prompt: string;
  imagePath: string;
  partSeconds: number;
  signal: AbortSignal;
}) {
  const result = await phospheneJson<{ ok?: boolean; id?: string }>(
    "/queue/add",
    {
      method: "POST",
      body: h3JobFields(input, input.partSeconds),
      signal: input.signal,
    },
  );
  if (
    result.ok !== true ||
    typeof result.id !== "string" ||
    !/^j-[a-zA-Z0-9_-]+$/.test(result.id)
  ) {
    throw new Error("Phosphene returned an invalid Hailuo H3 job ID.");
  }
  return result.id;
}

function lookupJob(status: PhospheneState, id: string) {
  const current = status.current?.id === id ? status.current : undefined;
  if (current) return { ...current, status: current.status ?? "running" };
  const queued = status.queue?.find((job) => job.id === id);
  if (queued) return { ...queued, status: queued.status ?? "queued" };
  return status.history?.find((job) => job.id === id) ?? null;
}

export async function waitForH3Job(
  id: string,
  onUpdate: (job: PhospheneJob) => void,
  signal: AbortSignal,
) {
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const status = await phospheneJson<PhospheneState>("/status", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    const job = lookupJob(status, id);
    if (job) {
      onUpdate(job);
      const state = (job.status ?? "").toLowerCase();
      if (terminal.has(state)) {
        if (state !== "done")
          throw new Error(
            `Phosphene job ${id} ended as ${state}${job.error ? ` — ${job.error}` : ""}`,
          );
        if (!job.output_path)
          throw new Error(
            `Phosphene job ${id} completed without an output file.`,
          );
        return job;
      }
    }
    await delay(15_000, undefined, { signal });
  }
  throw new Error(
    `Phosphene did not finish Hailuo H3 job ${id} within 30 minutes.`,
  );
}

export async function downloadPhospheneVideo(
  outputPath: string,
  signal: AbortSignal,
) {
  if (!outputPath.startsWith("/") || outputPath.includes("\0"))
    throw new Error("Phosphene returned an invalid output path.");
  const response = await phospheneRequest(
    `/file?path=${encodeURIComponent(outputPath)}`,
    { signal },
  );
  const contentType = response.headers.get("content-type") ?? "";
  if (
    !contentType.startsWith("video/") &&
    contentType !== "application/octet-stream"
  )
    throw new Error("Phosphene output is not a video file.");
  return Buffer.from(await response.arrayBuffer());
}

export async function cancelPhospheneJob(id: string) {
  const status = await phospheneJson<PhospheneState>("/status");
  const existing = lookupJob(status, id);
  const existingState = (existing?.status ?? "").toLowerCase();
  if (existing && terminal.has(existingState)) {
    return existingState === "cancelled" || existingState === "stopped"
      ? null
      : `Phosphene job ${id} ended as ${existingState} while cancellation was being requested.`;
  }
  if (status.current?.id === id) {
    await phospheneRequest(`/stop?id=${encodeURIComponent(id)}`, {
      method: "POST",
    });
  } else if (status.queue?.some((job) => job.id === id)) {
    await phospheneRequest("/queue/remove", {
      method: "POST",
      body: new URLSearchParams({ id }),
    });
  } else {
    return null;
  }

  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    const next = await phospheneJson<PhospheneState>("/status");
    const job = lookupJob(next, id);
    if (!job) return null;
    const state = (job.status ?? "").toLowerCase();
    if (state === "cancelled" || state === "stopped") return null;
    if (state === "done" || state === "failed" || state === "error") {
      return `Phosphene job ${id} ended as ${state} while cancellation was being confirmed.`;
    }
    await delay(2500);
  }
  throw new Error(`Phosphene did not confirm that ${id} stopped.`);
}
