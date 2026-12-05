import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evaluateTechnical } from "./qa.ts";
import * as mediaQa from "./qa.ts";

function render(args: string[], file: string) {
  const result = spawnSync("ffmpeg", ["-y", ...args, file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

function probe(file: string) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-i", file, "-f", "null", "-"], { encoding: "utf8" });
  return {
    fileExists: true,
    fileSizeBytes: statSync(file).size,
    exitCode: result.status,
    stderr: result.stderr,
  };
}

test("portrait, landscape, short, and corrupt media are judged correctly", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-qa-"));
  const valid = join(dir, "valid.mp4");
  const wide = join(dir, "wide.mp4");
  const short = join(dir, "short.mp4");
  const corrupt = join(dir, "corrupt.mp4");
  render(
    ["-f", "lavfi", "-i", "testsrc=size=270x480:rate=24:duration=11", "-f", "lavfi", "-i", "sine=frequency=440:duration=11", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"],
    valid,
  );
  render(
    ["-f", "lavfi", "-i", "testsrc=size=480x270:rate=24:duration=11", "-f", "lavfi", "-i", "sine=frequency=440:duration=11", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"],
    wide,
  );
  render(
    ["-f", "lavfi", "-i", "testsrc=size=270x480:rate=24:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"],
    short,
  );
  writeFileSync(corrupt, "this is not a video");

  assert.equal(evaluateTechnical(probe(valid)).valid, true);
  assert.equal(evaluateTechnical(probe(wide)).valid, false);
  assert.equal(evaluateTechnical(probe(short)).valid, false);
  const broken = evaluateTechnical(probe(corrupt));
  assert.equal(broken.valid, false);
  assert.equal(broken.decodable, false);

  const missing = evaluateTechnical({ fileExists: false, fileSizeBytes: 0, exitCode: null, stderr: "" });
  assert.equal(missing.valid, false);
});

test("the finished NomadGuard master passes technical QA", () => {
  const file = new URL("../../../public/demo/final-ad.mp4", import.meta.url);
  const path = file.pathname;
  const report = evaluateTechnical(probe(path));
  assert.equal(report.valid, true);
  assert.equal(report.resolution, "1080x1920");
  assert.equal(report.videoCodec, "h264");
  assert.equal(report.audioCodec, "aac");
  assert.ok((report.duration ?? 0) >= 10 && (report.duration ?? 0) <= 15);
  const qa = JSON.parse(readFileSync(new URL("../../../public/demo/qa-report.json", import.meta.url), "utf8"));
  assert.equal(qa.technical.valid, true);
  assert.equal(qa.creative.passed, true);
  assert.ok(qa.creative.overallScore >= 7.5);
});

test("technical QA records native source and 1080x1920 30fps export provenance", () => {
  const report = evaluateTechnical({
    fileExists: true,
    fileSizeBytes: 1200,
    exitCode: 0,
    stderr:
      "Duration: 00:00:16.00, start: 0.000000\nStream #0:0: Video: h264, yuv420p, 1080x1920, 30 fps\nStream #0:1: Audio: aac",
    requirements: {
      minDuration: 16,
      maxDuration: 16,
      aspectWidth: 9,
      aspectHeight: 16,
      aspectTolerance: 0.01,
      requireAudio: true,
      targetWidth: 1080,
      targetHeight: 1920,
      targetFps: 30,
      maxBlackSeconds: 0.05,
      maxFrozenSeconds: 0.5,
    },
    sourceWidth: 576,
    sourceHeight: 1024,
    sourceFps: 24,
    blackDuration: 0,
    frozenDuration: 0,
  });
  assert.equal(report.valid, true);
  assert.equal(report.frameRate, 30);
  assert.equal(report.resolution, "1080x1920");
  assert.equal(report.sourceResolution, "576x1024");
  assert.equal(report.upscaled, true);
});

test("visual QA exposes a strict structured result parser", () => {
  assert.equal(typeof mediaQa.parseVisualQaResult, "function");
});

test("technical QA rejects black frames and frozen shots", () => {
  const report = evaluateTechnical({
    fileExists: true,
    fileSizeBytes: 1200,
    exitCode: 0,
    stderr:
      "Duration: 00:00:03.00, start: 0.000000\nStream #0:0: Video: h264, yuv420p, 1080x1920, 30 fps\nStream #0:1: Audio: aac",
    blackDuration: 0.12,
    frozenDuration: 0.8,
    requirements: {
      minDuration: 3,
      maxDuration: 3,
      aspectWidth: 9,
      aspectHeight: 16,
      aspectTolerance: 0.01,
      requireAudio: true,
      targetWidth: 1080,
      targetHeight: 1920,
      targetFps: 30,
      maxBlackSeconds: 0.05,
      maxFrozenSeconds: 0.5,
    },
  });
  assert.equal(report.valid, false);
  assert.match(report.failures?.join(" ") ?? "", /Black frames/);
  assert.match(report.failures?.join(" ") ?? "", /Frozen frames/);
});

test("visual QA only passes when every requested visual criterion passes", () => {
  const result = mediaQa.parseVisualQaResult({
    passed: true,
    anatomy_correct: true,
    natural_motion: false,
    storyboard_adherent: true,
    character_consistent: true,
    distinct_composition: true,
    issues: [],
    notes: "The action is smooth.",
  });
  assert.equal(result.passed, false);
  assert.equal(result.model, null);
});
