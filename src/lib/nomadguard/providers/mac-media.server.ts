import { createSseParser } from "./opencode";
import {
  IMAGE_API_ALIAS,
  IMAGE_MODEL,
  VIDEO_MODEL,
  type MediaInfo,
  type MediaJob,
} from "../media-storyboard";

export { MediaError } from "../media-error.ts";
import { MediaError } from "../media-error.ts";

export function mediaConfig() {
  const base = process.env.MEDIA_API_BASE_URL;
  const token = process.env.MEDIA_API_TOKEN?.trim();
  if (!base || !token)
    throw new MediaError(
      503,
      "Set MEDIA_API_BASE_URL and MEDIA_API_TOKEN on the app server.",
    );
  const url = new URL(base);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new MediaError(503, "The Mac media server URL is invalid.");
  }
  // Production (Vercel) must never fall back to a MacBook loopback address:
  // it is unreachable there and silently hides misconfiguration. Local dev
  // (no VERCEL_ENV) keeps using http://127.0.0.1:7865.
  const vercelEnv = process.env.VERCEL_ENV;
  const isDeployed = vercelEnv === "production" || vercelEnv === "preview";
  const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];
  if (isDeployed && loopbackHosts.includes(url.hostname)) {
    throw new MediaError(
      503,
      "MEDIA_API_BASE_URL points at a loopback address in production. Set it to the remote HTTPS inference hostname (Cloudflare Tunnel) — see REMOTE_INFERENCE.md.",
    );
  }
  if (isDeployed && url.protocol !== "https:") {
    throw new MediaError(
      503,
      "MEDIA_API_BASE_URL must use HTTPS in production (remote inference hostname).",
    );
  }
  if (
    [process.env.IMAGE_PROVIDER, process.env.VIDEO_PROVIDER].some(
      (provider) => provider && provider !== "local_mlx",
    )
  ) {
    throw new MediaError(
      503,
      "The storyboard pipeline requires the local_mlx providers.",
    );
  }
  if (
    ![IMAGE_MODEL, IMAGE_API_ALIAS].includes(
      process.env.IMAGE_DEFAULT_MODEL || IMAGE_MODEL,
    ) ||
    (process.env.VIDEO_DEFAULT_MODEL || VIDEO_MODEL) !== VIDEO_MODEL
  ) {
    throw new MediaError(
      503,
      "The storyboard preset requires the configured FLUX and LTX models.",
    );
  }
  return {
    base: url.href.replace(/\/$/, ""),
    token,
    cfAccessClientId: process.env.CF_ACCESS_CLIENT_ID?.trim() || undefined,
    cfAccessClientSecret:
      process.env.CF_ACCESS_CLIENT_SECRET?.trim() || undefined,
    streaming: process.env.MEDIA_STREAMING_ENABLED === "true",
  };
}

export async function macRequest(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const { base, token, cfAccessClientId, cfAccessClientSecret } =
    mediaConfig();
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  // Cloudflare Access service token for tunneled deployments (server env
  // only; in production the tunnel rejects requests without it).
  if (cfAccessClientId && cfAccessClientSecret) {
    headers.set("CF-Access-Client-Id", cfAccessClientId);
    headers.set("CF-Access-Client-Secret", cfAccessClientSecret);
  }
  const response = await fetch(base + path, {
    ...init,
    headers,
    redirect: "error",
    signal: init.signal ?? AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      detail?: unknown;
    } | null;
    const detail =
      typeof payload?.detail === "string"
        ? payload.detail
        : JSON.stringify(payload?.detail ?? "");
    throw new MediaError(
      response.status,
      `Mac media API HTTP ${response.status}${detail ? ` — ${detail.slice(0, 350)}` : ""}`,
    );
  }
  return response;
}

export async function macJson<T>(path: string, init?: RequestInit): Promise<T> {
  return (await macRequest(path, init)).json() as Promise<T>;
}

export function macPost<T>(path: string, data?: object): Promise<T> {
  return macJson<T>(path, {
    method: "POST",
    ...(data
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(data),
        }
      : {}),
  });
}

export async function macInfo(): Promise<MediaInfo> {
  const [health, models, resources] = await Promise.all([
    macJson<MediaInfo["health"]>("/health"),
    macJson<MediaInfo["models"]>("/v1/models"),
    macJson<MediaInfo["resources"]>("/v1/system/resources"),
  ]);
  const configured = process.env.MEDIA_PORTRAIT_PRESET;
  const preset =
    configured === "native" || configured === "trim" || configured === "verify"
      ? configured
      : "disabled";
  return {
    health,
    models,
    resources,
    preset,
    streaming: mediaConfig().streaming,
  };
}

export function jobPath(kind: "image" | "video", id: string) {
  if (!/^(img|vid|cmp)_job_[a-f0-9]{8}$/.test(id))
    throw new MediaError(400, "Invalid Mac job ID.");
  return `/v1/${kind === "image" ? "images" : "videos"}/${id}`;
}

export function jobTerminal(status: string): boolean {
  return ["completed", "failed", "cancelled", "not_found"].includes(
    status.toLowerCase(),
  );
}

export async function waitForMacJob(
  kind: "image" | "video",
  id: string,
  onUpdate: (job: MediaJob) => void,
  signal: AbortSignal,
): Promise<MediaJob> {
  const path = jobPath(kind, id);
  const deadline = Date.now() + 30 * 60_000;
  const jobSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(deadline - Date.now()),
  ]);
  let current = await macJson<MediaJob>(path, {
    signal: AbortSignal.any([jobSignal, AbortSignal.timeout(15_000)]),
  });
  onUpdate(current);

  if (mediaConfig().streaming && !jobTerminal(current.status)) {
    const stream = new AbortController();
    const streamSignal = AbortSignal.any([jobSignal, stream.signal]);
    const connectTimeout = setTimeout(() => stream.abort(), 15_000);
    try {
      const response = await macRequest(path + "/events", {
        headers: { accept: "text/event-stream" },
        signal: streamSignal,
      });
      clearTimeout(connectTimeout);
      if (!response.body) throw new Error("The Mac event stream has no body.");
      const decoder = new TextDecoder();
      const parser = createSseParser((event) => {
        let update: MediaJob & { id?: string; job_id?: string };
        try {
          update = JSON.parse(event.data) as MediaJob & {
            id?: string;
            job_id?: string;
          };
        } catch {
          return;
        }
        if (
          (update.job_id ?? update.id) !== id ||
          typeof update.status !== "string"
        )
          return;
        const { status, progress, current_step, total_steps, elapsed_seconds } =
          update;
        current = {
          ...current,
          status,
          progress,
          current_step,
          total_steps,
          elapsed_seconds,
        };
        onUpdate(current);
      });
      const reader = response.body.getReader();
      try {
        while (!jobTerminal(current.status)) {
          const { done, value } = await reader.read();
          if (done) break;
          parser(decoder.decode(value, { stream: true }));
        }
      } finally {
        stream.abort();
        await reader.cancel().catch(() => undefined);
      }
    } catch {
      jobSignal.throwIfAborted();
    } finally {
      clearTimeout(connectTimeout);
    }
  }

  const { setTimeout: delay } = await import("node:timers/promises");
  // Fetch the authoritative record, including the error message omitted from SSE.
  for (;;) {
    jobSignal.throwIfAborted();
    try {
      current = await macJson<MediaJob>(path, {
        signal: AbortSignal.any([jobSignal, AbortSignal.timeout(15_000)]),
      });
      onUpdate(current);
      if (jobTerminal(current.status)) return current;
    } catch (error) {
      if (error instanceof MediaError && error.status < 500) throw error;
    }
    await delay(2500, undefined, { signal: jobSignal });
  }
}

export async function uploadMacImage(
  image: Blob,
  filename: string,
): Promise<string> {
  const form = new FormData();
  form.set("file", image, filename);
  const result = await macJson<{ asset_id: string }>("/v1/uploads", {
    method: "POST",
    body: form,
  });
  if (!/^asset_[a-f0-9]{12}$/.test(result.asset_id))
    throw new Error("The Mac API returned an invalid reference asset ID.");
  return result.asset_id;
}
