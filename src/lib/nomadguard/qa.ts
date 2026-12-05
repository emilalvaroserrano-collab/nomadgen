import { z } from "zod";
import type { TechnicalQa } from "./types";
import type { MediaVisualQa } from "./media-storyboard";

const visualQaSchema = z.object({
  passed: z.boolean(),
  anatomy_correct: z.boolean(),
  natural_motion: z.boolean(),
  storyboard_adherent: z.boolean(),
  character_consistent: z.boolean(),
  distinct_composition: z.boolean(),
  issues: z.array(z.string().trim().min(1).max(300)).max(12),
  notes: z.string().trim().max(1000),
});

export function parseVisualQaResult(raw: unknown): MediaVisualQa {
  const result = visualQaSchema.parse(raw);
  const passed =
    result.passed &&
    result.anatomy_correct &&
    result.natural_motion &&
    result.storyboard_adherent &&
    result.character_consistent &&
    result.distinct_composition &&
    result.issues.length === 0;
  return {
    passed,
    model: null,
    issues: result.issues,
    notes: result.notes,
  };
}

export type QaRequirements = {
  minDuration: number;
  maxDuration: number;
  aspectWidth: number;
  aspectHeight: number;
  aspectTolerance: number;
  requireAudio: boolean;
  targetWidth?: number;
  targetHeight?: number;
  targetFps?: number;
  maxBlackSeconds?: number;
  maxFrozenSeconds?: number;
};

export const PORTRAIT_REQUIREMENTS: QaRequirements = {
  minDuration: 10,
  maxDuration: 15,
  aspectWidth: 9,
  aspectHeight: 16,
  aspectTolerance: 0.02,
  requireAudio: true,
};

export function parseFfmpegReport(stderr: string): {
  duration: number | null;
  width: number | null;
  height: number | null;
  frameRate: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
} {
  const durationMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const videoMatch = stderr.match(/Video:\s*(\w+)[^\n]*?(\d{2,5})x(\d{2,5})/);
  const videoLine = stderr.match(/Video:[^\n]*/)?.[0];
  const frameRateMatch = videoLine?.match(/,\s*(\d+(?:\.\d+)?)\s*fps\b/i);
  const audioMatch = stderr.match(/Audio:\s*(\w+)/);
  const duration = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : null;
  return {
    duration,
    videoCodec: videoMatch?.[1] ?? null,
    width: videoMatch ? Number(videoMatch[2]) : null,
    height: videoMatch ? Number(videoMatch[3]) : null,
    frameRate: frameRateMatch ? Number(frameRateMatch[1]) : null,
    audioCodec: audioMatch?.[1] ?? null,
  };
}

export function evaluateTechnical(input: {
  fileExists: boolean;
  fileSizeBytes: number;
  exitCode: number | null;
  stderr: string;
  sourceWidth?: number;
  sourceHeight?: number;
  sourceFps?: number;
  blackDuration?: number;
  frozenDuration?: number;
  requirements?: QaRequirements;
}): TechnicalQa {
  const requirements = input.requirements ?? PORTRAIT_REQUIREMENTS;
  const failures: string[] = [];
  if (!input.fileExists) failures.push("Final file is missing.");
  if (input.fileExists && input.fileSizeBytes <= 0) failures.push("Final file is empty.");

  const parsed = parseFfmpegReport(input.stderr);
  const decodable = input.fileExists && input.exitCode === 0 && parsed.videoCodec !== null;
  if (input.fileExists && !decodable) failures.push("File could not be decoded as video.");

  if (parsed.duration === null) {
    if (input.fileExists) failures.push("Duration could not be read.");
  } else if (parsed.duration < requirements.minDuration || parsed.duration > requirements.maxDuration) {
    failures.push(
      `Duration ${parsed.duration.toFixed(2)}s is outside ${requirements.minDuration}–${requirements.maxDuration}s.`,
    );
  }

  let aspectRatio: string | null = null;
  if (parsed.width && parsed.height) {
    const actual = parsed.width / parsed.height;
    const expected = requirements.aspectWidth / requirements.aspectHeight;
    aspectRatio = `${requirements.aspectWidth}:${requirements.aspectHeight}`;
    if (Math.abs(actual - expected) / expected > requirements.aspectTolerance) {
      failures.push(`Aspect ratio ${parsed.width}x${parsed.height} is not ${aspectRatio}.`);
      aspectRatio = `${parsed.width}:${parsed.height}`;
    }
  } else if (input.fileExists) {
    failures.push("Resolution could not be read.");
  }

  if (
    requirements.targetWidth &&
    requirements.targetHeight &&
    parsed.width &&
    parsed.height &&
    (parsed.width !== requirements.targetWidth ||
      parsed.height !== requirements.targetHeight)
  ) {
    failures.push(
      `Resolution ${parsed.width}x${parsed.height} does not match ${requirements.targetWidth}x${requirements.targetHeight}.`,
    );
  }
  if (requirements.targetFps) {
    if (parsed.frameRate === null) {
      failures.push("Frame rate could not be read.");
    } else if (Math.abs(parsed.frameRate - requirements.targetFps) > 0.1) {
      failures.push(
        `Frame rate ${parsed.frameRate}fps does not match ${requirements.targetFps}fps.`,
      );
    }
  }
  if (
    requirements.maxBlackSeconds !== undefined &&
    (input.blackDuration === undefined ||
      input.blackDuration > requirements.maxBlackSeconds)
  ) {
    failures.push(
      input.blackDuration === undefined
        ? "Black-frame analysis was not run."
        : `Black frames were detected for ${input.blackDuration.toFixed(2)}s.`,
    );
  }
  if (
    requirements.maxFrozenSeconds !== undefined &&
    (input.frozenDuration === undefined ||
      input.frozenDuration > requirements.maxFrozenSeconds)
  ) {
    failures.push(
      input.frozenDuration === undefined
        ? "Frozen-frame analysis was not run."
        : `Frozen frames were detected for ${input.frozenDuration.toFixed(2)}s.`,
    );
  }

  if (requirements.requireAudio && !parsed.audioCodec) failures.push("Required audio stream is missing.");

  const sourceResolution =
    input.sourceWidth && input.sourceHeight
      ? `${input.sourceWidth}x${input.sourceHeight}`
      : null;
  return {
    fileExists: input.fileExists,
    decodable,
    fileSizeBytes: input.fileSizeBytes,
    duration: parsed.duration,
    resolution: parsed.width && parsed.height ? `${parsed.width}x${parsed.height}` : null,
    sourceResolution,
    sourceFrameRate: input.sourceFps ?? null,
    upscaled:
      input.sourceWidth && input.sourceHeight && parsed.width && parsed.height
        ? parsed.width > input.sourceWidth || parsed.height > input.sourceHeight
        : undefined,
    aspectRatio,
    videoCodec: parsed.videoCodec,
    audioCodec: parsed.audioCodec,
    frameRate: parsed.frameRate,
    valid: failures.length === 0,
    failures,
  };
}
