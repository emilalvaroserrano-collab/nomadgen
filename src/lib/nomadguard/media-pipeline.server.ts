import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { endCardPixels } from "./media-end-card.ts";
import { runMediaSceneVisualQa } from "./api";
import {
  LTX_VIDEO_SIZE,
  VIDEO_MODEL,
  VIDEO_SIZE,
  H3_VIDEO_MODEL,
  continuationRequestSeconds,
  mediaReferenceJobIdSchema,
  mediaStoryboardSchema,
  turboImageApiModel,
  type MediaArtifact,
  type MediaInfo,
  type MediaJob,
  type MediaLogEntry,
  type MediaSceneQa,
  type MediaRun,
  type MediaStage,
  type MediaStoryboard,
} from "./media-storyboard";
import {
  MediaError,
  jobPath,
  jobTerminal,
  macInfo,
  macJson,
  macPost,
  macRequest,
  mediaConfig,
  uploadMacImage,
  waitForMacJob,
} from "./providers/mac-media.server";
import {
  assertPhospheneIdle,
  cancelPhospheneJob,
  downloadPhospheneVideo,
  getPhospheneInfo,
  startH3Job,
  uploadPhospheneImage,
  waitForH3Job,
} from "./providers/phosphene.server";

const exec = promisify(execFile);
const active = new Set(["running", "cancelling"]);
const stageSchema = z
  .string()
  .regex(/^(image|final|scene_[0-9]{2}|reference_scene_[0-9]{2})$/)
  .transform((stage) => stage as MediaStage);
const assetKind = z.enum(["image", "video", "clip", "film"]);
const portraitFilter =
  `scale=${VIDEO_SIZE.width}:${VIDEO_SIZE.height}:force_original_aspect_ratio=increase,` +
  `crop=${VIDEO_SIZE.width}:${VIDEO_SIZE.height},fps=${VIDEO_SIZE.fps},setsar=1`;
type AssetKind = z.infer<typeof assetKind>;

const approvedSceneSchema = z.object({
  jobId: mediaReferenceJobIdSchema,
  url: z.string().max(500),
  qa: z.object({ passed: z.literal(true) }),
});

export const generationRequest = z
  .object({
    id: z.uuid(),
    stage: stageSchema,
    storyboard: mediaStoryboardSchema,
    reference: z
      .object({
        jobId: mediaReferenceJobIdSchema,
        url: z.string().max(500),
      })
      .optional(),
    approvedScenes: z.record(z.string(), approvedSceneSchema).optional(),
  })
  .superRefine((request, context) => {
    const sceneId =
      request.stage === "image"
        ? request.storyboard.scenes[0]?.id
        : request.stage.startsWith("reference_")
          ? request.stage.slice("reference_".length)
          : request.stage.startsWith("scene_")
            ? request.stage
            : null;
    if (
      sceneId &&
      !request.storyboard.scenes.some((scene) => scene.id === sceneId)
    ) {
      context.addIssue({
        code: "custom",
        path: ["stage"],
        message: `Scene ${sceneId} is not in this storyboard.`,
      });
    }
    if (request.stage === "final") {
      for (const scene of request.storyboard.scenes) {
        if (!request.approvedScenes?.[scene.id]) {
          context.addIssue({
            code: "custom",
            path: ["approvedScenes", scene.id],
            message:
              "Every scene must be visually reviewed and approved before export.",
          });
        }
      }
    }
  });

type GenerationInput = z.infer<typeof generationRequest>;
type Running = {
  state: MediaRun;
  signal: AbortController;
  listeners: Set<(state: MediaRun) => void>;
  input: string;
};

const globals = globalThis as typeof globalThis & {
  nomadMediaRuns?: Map<string, Running>;
};
const runs = (globals.nomadMediaRuns ??= new Map<string, Running>());

function publish(run: Running, update: Partial<MediaRun>) {
  run.state = { ...run.state, ...update };
  for (const listener of run.listeners) listener(run.state);
}

function addMediaLog(
  run: Running,
  stage: MediaStage,
  event: MediaLogEntry["event"],
  message: string,
  sceneId?: string,
) {
  const entry: MediaLogEntry = {
    at: new Date().toISOString(),
    stage,
    ...(sceneId ? { sceneId } : {}),
    event,
    message,
  };
  publish(run, { logs: [...run.state.logs, entry] });
}

export function findMediaRun(id: string): Running {
  const run = runs.get(id);
  if (!run)
    throw new MediaError(
      404,
      "This render session is no longer active on the app server.",
    );
  return run;
}

export function watchMediaRun(id: string): Response {
  const run = findMediaRun(id);
  let dispose = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const heartbeat = setInterval(
        () => controller.enqueue(encoder.encode(": keepalive\n\n")),
        15_000,
      );
      const listener = (state: MediaRun) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(state)}\n\n`),
        );
        if (!active.has(state.status)) {
          dispose();
          controller.close();
        }
      };
      dispose = () => {
        clearInterval(heartbeat);
        run.listeners.delete(listener);
      };
      run.listeners.add(listener);
      listener(run.state);
    },
    cancel() {
      dispose();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

export function cancelMediaRun(id: string): MediaRun {
  const run = findMediaRun(id);
  if (run.state.status === "running") {
    publish(run, { status: "cancelling" });
    run.signal.abort();
  }
  return run.state;
}

function assetProof(kind: AssetKind, id: string) {
  const { token } = mediaConfig();
  return createHmac("sha256", token)
    .update(`nomad-media:${kind}:${id}`)
    .digest("hex");
}

function assetUrl(kind: AssetKind, id: string) {
  return `/api/media/asset/${kind}/${id}?proof=${assetProof(kind, id)}`;
}

function assetFile(kind: "clip" | "film", id: string) {
  return join(tmpdir(), "nomadguard-media", `${id}-${kind}.mp4`);
}

export async function localMediaInfo(): Promise<MediaInfo> {
  const [media, phosphene] = await Promise.all([macInfo(), getPhospheneInfo()]);
  return { ...media, phosphene };
}

export async function generateMacStill(
  prompt: string,
  aspectRatio: string,
  signal: AbortSignal,
) {
  if ([...runs.values()].some((run) => active.has(run.state.status))) {
    throw new MediaError(
      409,
      "The Mac storyboard render is in progress. Generate the still after it finishes.",
    );
  }
  await assertPhospheneIdle(signal);
  const info = await macInfo();
  const model = turboImageApiModel(info.models);
  if (
    !model ||
    info.health.status !== "ok" ||
    info.resources.gpu_max_concurrent_jobs !== 1
  ) {
    throw new MediaError(
      503,
      "The Mac Turbo Q8 model or its single-worker scheduler is unavailable.",
    );
  }
  if (info.resources.gpu_busy || info.resources.queue_len > 0) {
    const active = info.resources.active_job
      ? ` Active job: ${info.resources.active_job}.`
      : "";
    throw new MediaError(
      409,
      `The Mac GPU is busy or queued; no image job was submitted.${active}`,
    );
  }
  const [width, height] =
    aspectRatio === "1:1"
      ? [768, 768]
      : aspectRatio === "16:9"
        ? [1280, 720]
        : [720, 1280];
  signal.throwIfAborted();
  const started = await macPost<MediaJob>("/v1/images/generations", {
    model,
    prompt,
    width,
    height,
    steps: 4,
    output_format: "png",
  });
  const job = await waitForMacJob("image", started.id, () => {}, signal);
  if (job.status.toLowerCase() !== "completed") {
    throw new MediaError(
      502,
      job.error ||
        `Mac image job ${job.id} ended as ${job.status.toLowerCase()}.`,
    );
  }
  return {
    url: assetUrl("image", job.id),
    jobId: job.id,
    elapsedSeconds: job.elapsed_seconds ?? null,
  };
}

export async function downloadMediaAsset(
  request: Request,
  kindParam: string,
  id: string,
) {
  const kind = assetKind.safeParse(kindParam);
  if (!kind.success) throw new MediaError(404, "Unknown media asset.");
  const path = jobPath(kind.data === "image" ? "image" : "video", id);
  const proof = new URL(request.url).searchParams.get("proof") ?? "";
  if (
    !/^[a-f0-9]{64}$/.test(proof) ||
    !timingSafeEqual(Buffer.from(proof), Buffer.from(assetProof(kind.data, id)))
  ) {
    throw new MediaError(403, "The media asset link is invalid.");
  }
  const range = request.headers.get("range");
  if (kind.data === "image" || kind.data === "video") {
    const response = await macRequest(path + "/download", {
      headers: range ? { range } : undefined,
    });
    const headers = new Headers();
    for (const name of [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
    ]) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set("cache-control", "private, max-age=3600");
    return new Response(response.body, { status: response.status, headers });
  }
  const file = assetFile(kind.data, id);
  const { size } = await stat(file).catch(() => {
    throw new MediaError(404, "The locally prepared MP4 is unavailable.");
  });
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  const start = match?.[1]
    ? Number(match[1])
    : match?.[2]
      ? Math.max(0, size - Number(match[2]))
      : 0;
  const end =
    match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  const headers = new Headers({
    "content-type": "video/mp4",
    "cache-control": "private, max-age=3600",
    "accept-ranges": "bytes",
  });
  if (
    range &&
    (!match || (!match[1] && !match[2]) || start >= size || end < start)
  ) {
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-length", String(end - start + 1));
  if (range) headers.set("content-range", `bytes ${start}-${end}/${size}`);
  const body = Readable.toWeb(
    createReadStream(file, { start, end }),
  ) as ReadableStream<Uint8Array>;
  return new Response(body, { status: range ? 206 : 200, headers });
}

async function submitMacJob(
  run: Running,
  kind: "image" | "video",
  path: string,
  data: object,
) {
  run.signal.signal.throwIfAborted();
  const job = await macPost<MediaJob>(path, data);
  jobPath(kind, job.id);
  publish(run, { job, jobIds: [...run.state.jobIds, job.id] });
  const result = await waitForMacJob(
    kind,
    job.id,
    (status) => publish(run, { job: status }),
    run.signal.signal,
  );
  if (result.status.toLowerCase() !== "completed") {
    throw new Error(
      `${job.id} ${result.status.toLowerCase()}${result.error ? ` — ${result.error}` : ""}`,
    );
  }
  return result;
}

function continuousPrompt(board: MediaStoryboard, prompt: string) {
  return `${prompt}\nCharacter: ${board.character_identity}\nVisual style: ${board.visual_style}`;
}

function scenePrompt(
  board: MediaStoryboard,
  scene: MediaStoryboard["scenes"][number],
  continuation = false,
) {
  const action = continuation
    ? "Continue naturally from the provided final frame. Complete only the remaining movement without restarting the action."
    : scene.prompt;
  return [
    action,
    `Camera: ${scene.camera}`,
    `Environment: ${scene.environment}`,
    `Composition: ${scene.composition}`,
    `Character consistency: ${board.character_identity}. ${scene.consistency}`,
    `Visual style: ${board.visual_style}`,
    "Natural real-time motion at normal speed: no slow motion, no speed ramping, no frozen or looping poses, and no repeated identical actions within the clip.",
    `Avoid: ${scene.negative_prompt}`,
    scene.sound_effects.length
      ? `Synchronized sound effects: ${scene.sound_effects.join("; ")}`
      : "",
    scene.narration ? `Narration: ${scene.narration}` : "",
    continuation
      ? "Preserve the exact character, wardrobe, environment, lens, lighting, motion direction and visual style."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function generateImage(
  run: Running,
  board: MediaStoryboard,
  scene: MediaStoryboard["scenes"][number],
  directory: string,
  apiModel: string,
): Promise<MediaArtifact> {
  await assertPhospheneIdle(run.signal.signal);
  const job = await submitMacJob(run, "image", "/v1/images/generations", {
    width: 768,
    height: 1344,
    steps: 4,
    model: apiModel,
    prompt: continuousPrompt(
      board,
      `${scene.reference_prompt}\nCamera: ${scene.camera}\nEnvironment: ${scene.environment}\nComposition: ${scene.composition}\nCharacter consistency: ${scene.consistency}`,
    ),
    idempotency_key: `${run.state.id}-${scene.id}-reference`,
  });
  const response = await macRequest(jobPath("image", job.id) + "/download");
  if (!response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error(`${job.id} did not return an image file.`);
  }
  const imagePath = join(directory, `${job.id}.png`);
  await writeFile(imagePath, Buffer.from(await response.arrayBuffer()));
  const { stdout } = await exec(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height",
      "-of",
      "json",
      imagePath,
    ],
    { signal: run.signal.signal, timeout: 30_000 },
  );
  const stream = (
    JSON.parse(stdout) as {
      streams?: { width?: number; height?: number }[];
    }
  ).streams?.[0];
  if (stream?.width !== 768 || stream?.height !== 1344) {
    throw new Error(
      `${job.id} produced ${stream?.width ?? "unknown"}×${stream?.height ?? "unknown"}; expected 768×1344.`,
    );
  }
  const url = assetUrl("image", job.id);
  return {
    jobId: job.id,
    url,
    sourceUrl: url,
    elapsedSeconds: job.elapsed_seconds ?? null,
    width: stream.width,
    height: stream.height,
    sceneId: scene.id,
  };
}

async function probe(
  path: string,
  signal: AbortSignal,
  requirePortrait = true,
) {
  const { stdout } = await exec(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,width,height,codec_name,pix_fmt,sample_aspect_ratio,avg_frame_rate,r_frame_rate:format=duration",
      "-of",
      "json",
      path,
    ],
    { signal, timeout: 30_000 },
  );
  const data = JSON.parse(stdout);
  const stream = data.streams?.find(
    (candidate: { codec_type?: string }) => candidate.codec_type === "video",
  );
  const duration = Number(data.format?.duration);
  const rate = (value: string | undefined) => {
    const [numerator, denominator] = (value ?? "").split("/").map(Number);
    if (!numerator || !denominator) return null;
    const result = numerator / denominator;
    return Number.isFinite(result) && result > 0 ? result : null;
  };
  const frameRate = rate(stream?.avg_frame_rate) ?? rate(stream?.r_frame_rate);
  if (
    !stream ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    (requirePortrait && stream.width * 16 !== stream.height * 9) ||
    !["1:1", "N/A", undefined].includes(stream.sample_aspect_ratio) ||
    frameRate === null
  ) {
    throw new Error("FFprobe found an invalid MP4 or a frame outside 9:16.");
  }
  return {
    duration,
    width: Number(stream.width),
    height: Number(stream.height),
    frameRate,
    videoCodec: String(stream.codec_name ?? ""),
    pixelFormat: String(stream.pix_fmt ?? ""),
    hasAudio:
      data.streams?.some(
        (candidate: { codec_type?: string }) =>
          candidate.codec_type === "audio",
      ) ?? false,
  };
}

async function inspectSceneSignals(path: string, signal: AbortSignal) {
  const { stderr } = await exec(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "info",
      "-xerror",
      "-i",
      path,
      "-vf",
      "blackdetect=d=0.05:pix_th=0.10,freezedetect=n=-50dB:d=0.5",
      "-an",
      "-f",
      "null",
      "-",
    ],
    { signal, timeout: 120_000 },
  );
  const blackDuration = [...stderr.matchAll(/black_duration:([\d.]+)/g)].reduce(
    (total, match) => total + Number(match[1]),
    0,
  );
  const frozenDuration = [
    ...stderr.matchAll(/freeze_duration:([\d.]+)/g),
  ].reduce((total, match) => total + Number(match[1]), 0);
  return { blackDuration, frozenDuration };
}

async function lastFrame(
  id: string,
  directory: string,
  signal: AbortSignal,
  kind: "clip" | "film" = "clip",
) {
  const frame = join(directory, "last-frame.png");
  const clip = assetFile(kind, id);
  // The last half-second is bounded in memory. Reverse it to select the actual final decoded frame.
  await exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-sseof",
      "-0.5",
      "-i",
      clip,
      "-vf",
      "reverse",
      "-frames:v",
      "1",
      "-update",
      "1",
      frame,
    ],
    { signal, timeout: 60_000 },
  );
  return new Blob([new Uint8Array(await readFile(frame))], {
    type: "image/png",
  });
}

function localVideoId() {
  return `cmp_job_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

async function loadSceneReference(
  reference: MediaArtifact,
  directory: string,
  signal: AbortSignal,
) {
  if (reference.jobId.startsWith("img_job_")) {
    return (
      await macRequest(jobPath("image", reference.jobId) + "/download", {
        signal,
      })
    ).blob();
  }
  return lastFrame(reference.jobId, directory, signal, "film");
}

async function prepareScene(
  source: string,
  assetId: string,
  scene: MediaStoryboard["scenes"][number],
  signal: AbortSignal,
) {
  const sceneFile = assetFile("film", assetId);
  const frameCount = Math.round(scene.duration_seconds * VIDEO_SIZE.fps);
  await exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-xerror",
      "-y",
      "-i",
      source,
      "-t",
      String(scene.duration_seconds),
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      portraitFilter,
      "-frames:v",
      String(frameCount),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ac",
      "2",
      "-ar",
      "48000",
      "-movflags",
      "+faststart",
      sceneFile,
    ],
    { signal, timeout: 120_000 },
  );
  const checked = await probe(sceneFile, signal);
  const signals = await inspectSceneSignals(sceneFile, signal);
  const failures: string[] = [];
  if (Math.abs(checked.duration - scene.duration_seconds) > 0.02) {
    failures.push(
      `Duration ${checked.duration.toFixed(3)}s does not match ${scene.duration_seconds}s.`,
    );
  }
  if (
    checked.width !== VIDEO_SIZE.width ||
    checked.height !== VIDEO_SIZE.height
  ) {
    failures.push(
      `Export is ${checked.width}x${checked.height}, expected ${VIDEO_SIZE.width}x${VIDEO_SIZE.height}.`,
    );
  }
  if (Math.abs(checked.frameRate - VIDEO_SIZE.fps) > 0.1) {
    failures.push(
      `Export is ${checked.frameRate}fps, expected ${VIDEO_SIZE.fps}fps.`,
    );
  }
  if (signals.blackDuration > 0.05) {
    failures.push(
      `Black frames were detected for ${signals.blackDuration.toFixed(2)}s.`,
    );
  }
  if (signals.frozenDuration > 0.5) {
    failures.push(
      `Frozen frames were detected for ${signals.frozenDuration.toFixed(2)}s.`,
    );
  }
  if (failures.length) {
    throw new Error(`Technical QA rejected ${scene.id}: ${failures.join(" ")}`);
  }
  return {
    file: sceneFile,
    ...checked,
    sourceDuration: checked.duration,
    blackDuration: signals.blackDuration,
    frozenDuration: signals.frozenDuration,
    technicalFailures: failures,
  };
}

function sceneQa(
  prepared: Awaited<ReturnType<typeof prepareScene>>,
): MediaSceneQa {
  return {
    passed: false,
    attempts: 1,
    technical: {
      duration: prepared.duration,
      width: prepared.width,
      height: prepared.height,
      frameRate: prepared.frameRate,
      blackDuration: prepared.blackDuration,
      frozenDuration: prepared.frozenDuration,
      failures: prepared.technicalFailures,
    },
    visual: {
      passed: false,
      model: "human-review",
      issues: ["Awaiting visual review."],
      notes: "",
    },
  };
}

async function visualQaFrames(
  artifact: MediaArtifact,
  scene: MediaStoryboard["scenes"][number],
  directory: string,
  signal: AbortSignal,
) {
  const times = [0.2, 0.5, 0.8];
  const frames: string[] = [];
  for (const [index, fraction] of times.entries()) {
    const frame = join(directory, `${scene.id}-qa-${index + 1}.jpg`);
    await exec(
      "ffmpeg",
      [
        "-v",
        "error",
        "-xerror",
        "-y",
        "-ss",
        (scene.duration_seconds * fraction).toFixed(3),
        "-i",
        assetFile("film", artifact.jobId),
        "-frames:v",
        "1",
        "-vf",
        "scale=768:-2",
        "-q:v",
        "3",
        frame,
      ],
      { signal, timeout: 30_000 },
    );
    frames.push(
      `data:image/jpeg;base64,${(await readFile(frame)).toString("base64")}`,
    );
  }
  return frames;
}

async function generatePhospheneScene(
  run: Running,
  board: MediaStoryboard,
  scene: MediaStoryboard["scenes"][number],
  reference: MediaArtifact,
  directory: string,
  partSeconds: number,
): Promise<MediaArtifact> {
  const signal = run.signal.signal;
  const image = await loadSceneReference(reference, directory, signal);
  const imagePath = await uploadPhospheneImage(
    image,
    `${run.state.id}-${scene.id}-reference.png`,
    signal,
  );
  const prompt = scenePrompt(board, scene);
  if (prompt.length > 4000) {
    throw new MediaError(
      400,
      `The ${scene.id} Hailuo H3 prompt exceeds Phosphene's 4,000-character limit.`,
    );
  }
  const jobId = await startH3Job({ prompt, imagePath, partSeconds, signal });
  publish(run, {
    job: {
      id: jobId,
      status: "queued",
      provider: "phosphene",
      model: H3_VIDEO_MODEL,
    },
    jobIds: [...run.state.jobIds, jobId],
  });
  const result = await waitForH3Job(
    jobId,
    (job) =>
      publish(run, {
        job: {
          id: jobId,
          status: job.status ?? "running",
          provider: "phosphene",
          model: H3_VIDEO_MODEL,
          elapsed_seconds: job.elapsed_sec ?? null,
        },
      }),
    signal,
  );
  const source = join(directory, `${localVideoId()}-source.mp4`);
  const outputPath = result.output_path;
  if (!outputPath) {
    throw new Error(`Phosphene job ${jobId} has no output file.`);
  }
  await writeFile(source, await downloadPhospheneVideo(outputPath, signal));
  const measured = await probe(source, signal, false);
  if (measured.duration < scene.duration_seconds) {
    throw new Error(
      `Hailuo H3 returned ${measured.duration.toFixed(3)}s; ${scene.duration_seconds}s are required. No slow motion was applied.`,
    );
  }
  const assetId = localVideoId();
  const prepared = await prepareScene(source, assetId, scene, signal);
  const url = assetUrl("film", assetId);
  return {
    jobId: assetId,
    sceneId: scene.id,
    providerJobId: jobId,
    url,
    sourceUrl: url,
    elapsedSeconds: result.elapsed_sec ?? null,
    duration: prepared.duration,
    width: prepared.width,
    height: prepared.height,
    frameRate: prepared.frameRate,
    hasAudio: prepared.hasAudio,
    sourceDuration: measured.duration,
    referenceJobId: reference.jobId,
    sourceWidth: measured.width,
    sourceHeight: measured.height,
    sourceFrameRate: measured.frameRate,
    upscaled:
      VIDEO_SIZE.width > measured.width || VIDEO_SIZE.height > measured.height,
    qa: sceneQa(prepared),
  };
}

async function generateMacScene(
  run: Running,
  board: MediaStoryboard,
  scene: MediaStoryboard["scenes"][number],
  sceneReference: MediaArtifact,
  directory: string,
): Promise<MediaArtifact> {
  const signal = run.signal.signal;
  await assertPhospheneIdle(signal);
  const clipIds: string[] = [];
  const clipFacts: Awaited<ReturnType<typeof probe>>[] = [];
  const elapsed: number[] = [];
  let totalDuration = 0;
  let firstReferenceAssetId = "";
  const maxClipCount = 4;

  while (totalDuration < scene.duration_seconds - 1 / VIDEO_SIZE.fps) {
    const continuation = clipIds.length > 0;
    if (clipIds.length >= maxClipCount) {
      throw new Error(
        `The Mac model produced ${totalDuration.toFixed(3)}s across ${maxClipCount} clips; ${scene.duration_seconds}s are required.`,
      );
    }
    const reference = continuation
      ? await lastFrame(clipIds.at(-1)!, directory, signal, "clip")
      : await loadSceneReference(sceneReference, directory, signal);
    const referenceAssetId = await uploadMacImage(
      reference,
      `${run.state.id}-${scene.id}-${clipIds.length}-reference.png`,
    );
    if (!firstReferenceAssetId) firstReferenceAssetId = referenceAssetId;
    const requestedSeconds = continuation
      ? (continuationRequestSeconds(scene.duration_seconds, totalDuration) ??
        scene.duration_seconds)
      : scene.duration_seconds;
    const prompt = scenePrompt(board, scene, continuation);
    if (prompt.length > 4000) {
      throw new MediaError(
        400,
        `The ${scene.id} video prompt exceeds the Mac API's 4,000-character limit.`,
      );
    }
    const job = await submitMacJob(run, "video", "/v1/videos/generations", {
      ...LTX_VIDEO_SIZE,
      model: scene.model,
      prompt,
      mode: "image-to-video",
      reference_asset_id: referenceAssetId,
      duration_seconds: requestedSeconds,
      quality: "draft",
      idempotency_key: `${run.state.id}-${scene.id}-${clipIds.length}`,
    });
    const source = join(directory, `${job.id}-source.mp4`);
    await writeFile(
      source,
      Buffer.from(
        await (
          await macRequest(jobPath("video", job.id) + "/download", { signal })
        ).arrayBuffer(),
      ),
    );
    const measured = await probe(source, signal, false);
    if (measured.duration <= 0)
      throw new Error(`${job.id} returned an empty video.`);
    const clip = assetFile("clip", job.id);
    await exec(
      "ffmpeg",
      [
        "-v",
        "error",
        "-xerror",
        "-y",
        "-i",
        source,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        portraitFilter,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
        clip,
      ],
      { signal, timeout: 120_000 },
    );
    const checked = await probe(clip, signal);
    clipIds.push(job.id);
    clipFacts.push(checked);
    if (typeof job.elapsed_seconds === "number")
      elapsed.push(job.elapsed_seconds);
    totalDuration += measured.duration;
  }

  if (clipFacts.some((item) => item.hasAudio !== clipFacts[0]?.hasAudio)) {
    throw new Error(
      "Generated continuation clips disagree about audio streams.",
    );
  }
  const concatList = join(directory, `${scene.id}-clips.txt`);
  await writeFile(
    concatList,
    clipIds.map((id) => `file '${assetFile("clip", id)}'`).join("\n"),
  );
  const source = join(directory, `${scene.id}-combined.mp4`);
  await exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-xerror",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatList,
      "-c",
      "copy",
      source,
    ],
    { signal, timeout: 120_000 },
  );
  const finalJobId = clipIds.at(-1)!;
  const prepared = await prepareScene(source, finalJobId, scene, signal);
  const rawSource = join(directory, `${clipIds[0]}-source.mp4`);
  const rawFacts = await probe(rawSource, signal, false);
  return {
    jobId: finalJobId,
    sceneId: scene.id,
    url: assetUrl("film", finalJobId),
    sourceUrl: assetUrl("video", clipIds[0]!),
    elapsedSeconds:
      elapsed.length === clipIds.length
        ? elapsed.reduce((sum, value) => sum + value, 0)
        : null,
    duration: prepared.duration,
    width: prepared.width,
    height: prepared.height,
    frameRate: prepared.frameRate,
    sourceDuration: totalDuration,
    sourceWidth: rawFacts.width,
    sourceHeight: rawFacts.height,
    sourceFrameRate: rawFacts.frameRate,
    upscaled:
      VIDEO_SIZE.width > rawFacts.width || VIDEO_SIZE.height > rawFacts.height,
    referenceJobId: sceneReference.jobId,
    referenceAssetId: firstReferenceAssetId,
    clipJobIds: clipIds,
    hasAudio: prepared.hasAudio,
    qa: sceneQa(prepared),
  };
}

async function generateScene(
  run: Running,
  board: MediaStoryboard,
  scene: MediaStoryboard["scenes"][number],
  reference: MediaArtifact,
  directory: string,
  phosphenePartSeconds: number | null,
): Promise<MediaArtifact> {
  if (scene.model === H3_VIDEO_MODEL) {
    if (phosphenePartSeconds === null) {
      throw new MediaError(
        503,
        "Phosphene did not advertise a supported Hailuo H3 clip duration.",
      );
    }
    return generatePhospheneScene(
      run,
      board,
      scene,
      reference,
      directory,
      phosphenePartSeconds,
    );
  }
  return generateMacScene(run, board, scene, reference, directory);
}

async function composeFilm(
  run: Running,
  board: MediaStoryboard,
  directory: string,
  scenes: MediaArtifact[],
) {
  const signal = run.signal.signal;
  if (
    scenes.length !== board.scenes.length ||
    scenes.some(
      (artifact, index) => artifact.sceneId !== board.scenes[index]?.id,
    )
  ) {
    throw new Error(
      "The completed scene artifacts do not match the storyboard timeline.",
    );
  }
  if (new Set(scenes.map((scene) => scene.hasAudio)).size > 1) {
    throw new Error(
      "The generated scenes disagree about audio streams; refusing to discard or fabricate narration.",
    );
  }
  if (
    scenes.some(
      (scene, index) =>
        Math.abs(
          (scene.duration ?? 0) - board.scenes[index]!.duration_seconds,
        ) > 0.02,
    )
  ) {
    throw new Error("A prepared scene does not match its storyboard duration.");
  }
  const clipIds = scenes.flatMap((scene) => scene.clipJobIds ?? [scene.jobId]);
  const output = join(directory, "final.mp4");
  const sourceDuration = scenes.reduce(
    (sum, scene) => sum + (scene.sourceDuration ?? scene.duration ?? 0),
    0,
  );
  const outputId = localVideoId();
  const list = join(directory, "segments.txt");
  const files = scenes.map(({ jobId }) => assetFile("film", jobId));
  if (board.end_card) {
    const card = join(directory, "end-card.ppm");
    const cardVideo = join(directory, "end-card.mp4");
    await writeFile(
      card,
      endCardPixels(board.end_card.brand, board.end_card.cta),
    );
    const cardArgs = [
      "-v",
      "error",
      "-xerror",
      "-y",
      "-loop",
      "1",
      "-framerate",
      String(VIDEO_SIZE.fps),
      "-i",
      card,
    ];
    if (scenes[0]?.hasAudio) {
      cardArgs.push(
        "-f",
        "lavfi",
        "-t",
        "1",
        "-i",
        "anullsrc=channel_layout=stereo:sample_rate=48000",
      );
    }
    cardArgs.push(
      "-t",
      "1",
      "-frames:v",
      String(VIDEO_SIZE.fps),
      "-map",
      "0:v:0",
    );
    if (scenes[0]?.hasAudio) cardArgs.push("-map", "1:a:0");
    cardArgs.push(
      "-r",
      String(VIDEO_SIZE.fps),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
    );
    if (scenes[0]?.hasAudio)
      cardArgs.push("-c:a", "aac", "-ac", "2", "-ar", "48000");
    cardArgs.push("-movflags", "+faststart", cardVideo);
    await exec("ffmpeg", cardArgs, { signal, timeout: 120_000 });
    files.push(cardVideo);
  }
  await writeFile(list, files.map((file) => `file '${file}'`).join("\n"));
  await exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      list,
      "-t",
      String(board.duration_seconds),
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      output,
    ],
    { signal, timeout: 120_000 },
  );
  const checked = await probe(output, signal);
  if (
    Math.abs(checked.duration - board.duration_seconds) > 0.02 ||
    checked.width !== VIDEO_SIZE.width ||
    checked.height !== VIDEO_SIZE.height ||
    Math.abs(checked.frameRate - VIDEO_SIZE.fps) > 0.1
  ) {
    throw new Error(
      `Composed film is ${checked.duration}s at ${checked.width}x${checked.height}/${checked.frameRate}fps; expected ${board.duration_seconds}s at ${VIDEO_SIZE.width}x${VIDEO_SIZE.height}/${VIDEO_SIZE.fps}fps.`,
    );
  }
  const signals = await inspectSceneSignals(output, signal);
  if (signals.blackDuration > 0.05 || signals.frozenDuration > 0.5) {
    throw new Error(
      `Final technical QA rejected the film (black ${signals.blackDuration.toFixed(2)}s, frozen ${signals.frozenDuration.toFixed(2)}s).`,
    );
  }
  await exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-xerror",
      "-i",
      output,
      "-map",
      "0:v:0",
      "-f",
      "null",
      "-",
    ],
    { signal, timeout: 120_000 },
  );
  await rename(output, assetFile("film", outputId));
  const url = assetUrl("film", outputId);
  return {
    jobId: outputId,
    url,
    sourceUrl: url,
    elapsedSeconds: null,
    ...checked,
    sourceDuration,
    hasAudio: scenes.every((scene) => scene.hasAudio),
    clipJobIds: clipIds,
  };
}

export function retryMediaExport(id: string): MediaRun {
  const run = findMediaRun(id);
  const parsedInput = JSON.parse(run.input) as { storyboard?: unknown };
  const board = mediaStoryboardSchema.parse(parsedInput.storyboard);
  const scenes = board.scenes.map(
    (scene) => run.state.artifacts[scene.id as MediaStage],
  );
  if (
    run.state.status !== "failed" ||
    run.state.stage !== "final" ||
    scenes.some((scene) => !scene)
  ) {
    throw new MediaError(
      409,
      "Every storyboard scene and a failed export are required to retry.",
    );
  }
  if ([...runs.values()].some((other) => active.has(other.state.status))) {
    throw new MediaError(409, "A Mac render is already in progress.");
  }
  run.signal = new AbortController();
  publish(run, { status: "running", error: null });
  const directory = join(tmpdir(), "nomadguard-media", id);
  void (async () => {
    try {
      const final = await composeFilm(
        run,
        board,
        directory,
        scenes as MediaArtifact[],
      );
      run.signal.signal.throwIfAborted();
      publish(run, {
        status: "complete",
        artifacts: { ...run.state.artifacts, final },
      });
    } catch (error) {
      publish(run, {
        status: run.signal.signal.aborted ? "cancelled" : "failed",
        error: run.signal.signal.aborted
          ? null
          : error instanceof Error
            ? error.message
            : "Export retry failed.",
      });
    }
  })();
  return run.state;
}

async function confirmCancellation(run: Running, job: MediaJob) {
  if (job.provider === "phosphene") return cancelPhospheneJob(job.id);
  const kind = job.id.startsWith("img_") ? "image" : "video";
  await macPost(`/v1/jobs/${job.id}/cancel`).catch((error: unknown) => {
    // The upstream job may have reached a terminal state between the abort and this request.
    if (!(error instanceof MediaError && error.status === 400)) throw error;
  });
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    const [detail, resources] = await Promise.all([
      macJson<MediaJob>(jobPath(kind, job.id)),
      macJson<MediaInfo["resources"]>("/v1/system/resources"),
    ]);
    publish(run, { job: detail });
    if (jobTerminal(detail.status) && resources.active_job !== job.id) {
      return detail.status.toLowerCase() === "cancelled"
        ? null
        : `The Mac job ended as ${detail.status.toLowerCase()} after cancellation. The app stopped the remaining stages.`;
    }
    await delay(2500);
  }
  throw new Error(`The Mac did not confirm that ${job.id} stopped.`);
}

async function produce(run: Running, input: GenerationInput) {
  try {
    const info = await macInfo();
    if (
      info.health.status !== "ok" ||
      info.resources.gpu_max_concurrent_jobs !== 1
    ) {
      throw new MediaError(
        503,
        "The Mac API must be healthy and configured for exactly one GPU worker.",
      );
    }
    const requiresImage =
      input.stage === "image" || input.stage.startsWith("reference_");
    const requiresVideo = input.stage.startsWith("scene_");
    const board = input.storyboard;
    const requestedSceneId = input.stage.startsWith("scene_")
      ? input.stage
      : input.stage.startsWith("reference_")
        ? input.stage.slice("reference_".length)
        : null;
    const requestedScenes =
      input.stage === "final"
        ? board.scenes
        : requestedSceneId
          ? board.scenes.filter((scene) => scene.id === requestedSceneId)
          : input.stage === "image"
            ? board.scenes.slice(0, 1)
            : [];
    const needsLtx =
      requiresVideo &&
      requestedScenes.some((scene) => scene.model === VIDEO_MODEL);
    const needsH3 =
      requiresVideo &&
      requestedScenes.some((scene) => scene.model === H3_VIDEO_MODEL);
    const imageModel = turboImageApiModel(info.models);
    const available = (id: string) =>
      info.models.some((model) => model.id === id && model.available);
    if (requiresImage && !imageModel) {
      throw new MediaError(503, "A required Mac model is unavailable.");
    }
    if (
      requiresVideo &&
      (info.resources.gpu_busy || info.resources.queue_len > 0)
    ) {
      throw new MediaError(
        409,
        "The Mac GPU is busy or queued; no video job was submitted.",
      );
    }
    if (
      requiresImage &&
      (info.resources.gpu_busy || info.resources.queue_len > 0)
    ) {
      throw new MediaError(
        409,
        "The Mac GPU is busy or queued; no reference-image job was submitted.",
      );
    }
    if (needsLtx && !available(VIDEO_MODEL)) {
      throw new MediaError(503, "The Mac LTX video model is unavailable.");
    }
    if (needsLtx && info.preset === "disabled") {
      throw new MediaError(
        409,
        "The portrait preset is disabled pending a verified Mac duration and aspect ratio.",
      );
    }
    let phosphenePartSeconds: number | null = null;
    if (needsH3) {
      const phosphene = await getPhospheneInfo();
      if (!phosphene.configured || !phosphene.available) {
        throw new MediaError(
          503,
          phosphene.error ?? "Hailuo H3 is unavailable in Phosphene.",
        );
      }
      if (phosphene.gpu_busy || phosphene.queue_len > 0) {
        throw new MediaError(
          409,
          "The Phosphene GPU is busy or queued; no Hailuo H3 job was submitted.",
        );
      }
      phosphenePartSeconds = phosphene.part_seconds;
    }
    const directory = join(tmpdir(), "nomadguard-media", run.state.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const record = (stage: MediaStage, artifact: MediaArtifact) =>
      publish(run, {
        artifacts: { ...run.state.artifacts, [stage]: artifact },
      });
    const stage = (next: MediaStage) => {
      const sceneIndex = board.scenes.findIndex((scene) => scene.id === next);
      publish(run, {
        stage: next,
        job: null,
        ...(sceneIndex >= 0
          ? { sceneIndex: sceneIndex + 1, sceneCount: board.scenes.length }
          : {}),
      });
    };
    if (input.stage === "image" && imageModel) {
      stage("image");
      addMediaLog(
        run,
        "image",
        "started",
        "Generating opening reference image.",
      );
      const firstScene = board.scenes[0]!;
      record(
        "image",
        await generateImage(run, board, firstScene, directory, imageModel),
      );
      addMediaLog(
        run,
        "image",
        "completed",
        "Opening reference image generated.",
      );
    }
    if (input.stage.startsWith("reference_") && imageModel) {
      const scene = requestedScenes[0]!;
      stage(input.stage);
      addMediaLog(
        run,
        input.stage,
        "started",
        `Generating an independent reference for ${scene.id}.`,
        scene.id,
      );
      record(
        input.stage,
        await generateImage(run, board, scene, directory, imageModel),
      );
      addMediaLog(
        run,
        input.stage,
        "completed",
        `Reference image for ${scene.id} generated.`,
        scene.id,
      );
    }
    const producedScenes: MediaArtifact[] = [];
    if (input.stage === "final") {
      for (const scene of board.scenes) {
        stage(scene.id as MediaStage);
        const approval = input.approvedScenes![scene.id]!;
        if (approval.url !== assetUrl("film", approval.jobId)) {
          throw new MediaError(
            409,
            `The approval for ${scene.id} does not match its generated scene.`,
          );
        }
        const checked = await probe(
          assetFile("film", approval.jobId),
          run.signal.signal,
        );
        const signals = await inspectSceneSignals(
          assetFile("film", approval.jobId),
          run.signal.signal,
        );
        const failures: string[] = [];
        if (Math.abs(checked.duration - scene.duration_seconds) > 0.02)
          failures.push("Duration does not match the storyboard.");
        if (
          checked.width !== VIDEO_SIZE.width ||
          checked.height !== VIDEO_SIZE.height
        )
          failures.push("Resolution does not match 1080x1920.");
        if (Math.abs(checked.frameRate - VIDEO_SIZE.fps) > 0.1)
          failures.push("Frame rate does not match 30fps.");
        if (signals.blackDuration > 0.05)
          failures.push("Black frames exceed the allowed limit.");
        if (signals.frozenDuration > 0.5)
          failures.push("Frozen frames exceed the allowed limit.");
        if (failures.length) {
          throw new Error(
            `Technical QA rejected ${scene.id}: ${failures.join(" ")}`,
          );
        }
        const url = assetUrl("film", approval.jobId);
        const artifact: MediaArtifact = {
          jobId: approval.jobId,
          sceneId: scene.id,
          url,
          sourceUrl: url,
          elapsedSeconds: null,
          duration: checked.duration,
          sourceDuration: checked.duration,
          width: checked.width,
          height: checked.height,
          frameRate: checked.frameRate,
          hasAudio: checked.hasAudio,
          qa: {
            passed: true,
            attempts: 1,
            technical: {
              duration: checked.duration,
              width: checked.width,
              height: checked.height,
              frameRate: checked.frameRate,
              blackDuration: signals.blackDuration,
              frozenDuration: signals.frozenDuration,
              failures,
            },
            visual: {
              passed: true,
              model: "human-review",
              issues: [],
              notes: "Scene was approved in the studio review.",
            },
          },
        };
        record(scene.id as MediaStage, artifact);
        producedScenes.push(artifact);
        addMediaLog(
          run,
          scene.id as MediaStage,
          "qa",
          "Scene passed export technical checks and was visually approved.",
          scene.id,
        );
      }
      stage("final");
      record("final", await composeFilm(run, board, directory, producedScenes));
      addMediaLog(
        run,
        "final",
        "completed",
        "Final composition passed duration, resolution, frame-rate, black-frame and freeze checks.",
      );
    } else if (input.stage.startsWith("scene_")) {
      const scene = requestedScenes[0]!;
      stage(scene.id as MediaStage);
      addMediaLog(
        run,
        scene.id as MediaStage,
        "started",
        `Generating ${scene.duration_seconds}s scene.`,
        scene.id,
      );
      const sceneIndex = board.scenes.findIndex((item) => item.id === scene.id);
      const priorSceneId =
        sceneIndex > 0 ? board.scenes[sceneIndex - 1]?.id : undefined;
      const previousScene = priorSceneId
        ? run.state.artifacts[priorSceneId as MediaStage]
        : undefined;
      let reference: MediaArtifact | undefined;
      if (scene.reference_mode === "previous_scene_last_frame") {
        reference = input.reference
          ? {
              jobId: input.reference.jobId,
              url: input.reference.url,
              sourceUrl: input.reference.url,
              elapsedSeconds: null,
            }
          : previousScene;
      } else if (input.reference) {
        reference = {
          jobId: input.reference.jobId,
          url: input.reference.url,
          sourceUrl: input.reference.url,
          elapsedSeconds: null,
        };
      }
      if (!reference) {
        throw new MediaError(
          409,
          `Generate ${scene.reference_mode === "independent" ? "the reference image for" : "the previous scene before"} ${scene.id}.`,
        );
      }
      let acceptedArtifact: MediaArtifact | null = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        const artifact = await generateScene(
          run,
          board,
          scene,
          reference,
          directory,
          phosphenePartSeconds,
        );
        if (!artifact.qa)
          throw new Error(`Technical QA data is missing for ${scene.id}.`);
        artifact.qa.attempts = attempt;
        try {
          const frames = await visualQaFrames(
            artifact,
            scene,
            directory,
            run.signal.signal,
          );
          artifact.qa.visual = await runMediaSceneVisualQa({
            frames,
            scenePrompt: [
              scene.prompt,
              `Camera: ${scene.camera}`,
              `Environment: ${scene.environment}`,
              `Composition: ${scene.composition}`,
              `Avoid: ${scene.negative_prompt}`,
            ].join("\n"),
            identity: `${board.character_identity}. ${scene.consistency}`,
          });
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : "The vision QA call failed.";
          artifact.qa.visual = {
            passed: false,
            model: null,
            issues: ["Automated visual QA is unavailable."],
            notes: message.slice(0, 1000),
          };
          artifact.qa.passed = false;
          record(scene.id as MediaStage, artifact);
          addMediaLog(
            run,
            scene.id as MediaStage,
            "failed",
            `Visual QA is unavailable; scene held for review: ${message}`,
            scene.id,
          );
          throw new Error(
            `Visual QA could not run for ${scene.id}; the clip is held for review. ${message}`,
          );
        }
        artifact.qa.passed =
          artifact.qa.visual.passed &&
          artifact.qa.technical.failures.length === 0;
        addMediaLog(
          run,
          scene.id as MediaStage,
          "qa",
          artifact.qa.passed
            ? `Visual QA passed on attempt ${attempt}.`
            : `Visual QA rejected the scene: ${artifact.qa.visual.issues.join(" ") || artifact.qa.visual.notes}`,
          scene.id,
        );
        if (artifact.qa.passed) {
          acceptedArtifact = artifact;
          break;
        }
        if (attempt === 1) {
          addMediaLog(
            run,
            scene.id as MediaStage,
            "retry",
            "Regenerating only this scene after visual QA rejection.",
            scene.id,
          );
        } else {
          record(scene.id as MediaStage, artifact);
          addMediaLog(
            run,
            scene.id as MediaStage,
            "failed",
            "Visual QA rejected both attempts; scene is held for review.",
            scene.id,
          );
          throw new Error(
            `Visual QA rejected ${scene.id} after two attempts. Review or regenerate this scene.`,
          );
        }
      }
      if (!acceptedArtifact)
        throw new Error(`Scene ${scene.id} did not pass visual QA.`);
      record(scene.id as MediaStage, acceptedArtifact);
      addMediaLog(
        run,
        scene.id as MediaStage,
        "completed",
        "Scene generated and passed technical and visual QA.",
        scene.id,
      );
    }
    run.signal.signal.throwIfAborted();
    publish(run, { status: "complete" });
  } catch (error) {
    const job = run.state.job;
    let cancellationError: string | null = null;
    let cancelled = run.signal.signal.aborted;
    const h3Terminal =
      job?.provider === "phosphene" &&
      ["done", "failed", "cancelled", "stopped", "error"].includes(
        job.status.toLowerCase(),
      );
    if (
      job?.provider === "phosphene" &&
      ["done", "failed", "error"].includes(job.status.toLowerCase()) &&
      cancelled
    ) {
      cancelled = false;
      cancellationError = `Phosphene job ${job.id} ended as ${job.status.toLowerCase()} before cancellation was confirmed.`;
    }
    if (job && !(h3Terminal || jobTerminal(job.status)) && cancelled) {
      try {
        cancellationError = await confirmCancellation(run, job);
      } catch (cause) {
        cancelled = false;
        cancellationError =
          cause instanceof Error
            ? cause.message
            : "Cancellation could not be confirmed.";
      }
    }
    const errorMessage =
      cancellationError ??
      (cancelled
        ? null
        : error instanceof Error
          ? error.message
          : "Mac media generation failed.");
    if (errorMessage) {
      addMediaLog(run, run.state.stage as MediaStage, "failed", errorMessage);
    }
    publish(run, {
      status: cancelled ? "cancelled" : "failed",
      error: errorMessage,
    });
  } finally {
    const expiry = setTimeout(
      () => runs.delete(run.state.id),
      24 * 60 * 60_000,
    );
    expiry.unref?.();
  }
}

export function startMediaRun(input: GenerationInput): MediaRun {
  const key = JSON.stringify(input);
  const existing = runs.get(input.id);
  if (existing) {
    if (existing.input !== key)
      throw new MediaError(
        409,
        "A different request already uses this render ID.",
      );
    return existing.state;
  }
  if (input.stage.startsWith("scene_")) {
    const scene = input.storyboard.scenes.find(
      (item) => item.id === input.stage,
    )!;
    const kind = scene.reference_mode === "independent" ? "image" : "film";
    if (
      !input.reference ||
      input.reference.url !== assetUrl(kind, input.reference.jobId)
    ) {
      throw new MediaError(
        409,
        `Generate ${kind === "image" ? `the reference image for ${scene.id}` : "the previous scene"} first.`,
      );
    }
  }
  if ([...runs.values()].some((run) => active.has(run.state.status))) {
    throw new MediaError(409, "A Mac render is already in progress.");
  }
  const run: Running = {
    state: {
      id: input.id,
      stage: input.stage,
      status: "running",
      job: null,
      jobIds: [],
      artifacts: {},
      logs: [],
      error: null,
    },
    signal: new AbortController(),
    listeners: new Set(),
    input: key,
  };
  runs.set(input.id, run);
  void produce(run, input);
  return run.state;
}
