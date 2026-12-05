import assert from "node:assert/strict";
import { test } from "node:test";
import {
  continuationRequestSeconds,
  IMAGE_API_ALIAS,
  IMAGE_MODEL,
  turboImageApiModel,
  H3_VIDEO_MODEL,
  VIDEO_MODEL,
  createDefaultMediaStoryboard,
  createMediaSceneTimeline,
  migrateMediaStoryboard,
  mediaReferenceJobIdSchema,
  nextIncompleteMediaStage,
  mediaStoryboardSchema,
} from "./media-storyboard.ts";

function storyboard(durationSeconds = 16) {
  const endCardDuration = durationSeconds === 16 ? 1 : 0;
  const sceneDuration = durationSeconds - endCardDuration;
  const count = Math.ceil(sceneDuration / 3);
  const scenes = Array.from({ length: count }, (_, index) => {
    const start = index * 3;
    const end = Math.min(start + 3, sceneDuration);
    return {
      id: `scene_${String(index + 1).padStart(2, "0")}`,
      start,
      end,
      duration_seconds: end - start,
      model: VIDEO_MODEL,
      reference_mode: "independent",
      reference_prompt: `Portrait reference for scene ${index + 1}`,
      prompt: `Scene ${index + 1} action`,
      camera: `Camera setup ${index + 1}`,
      environment: `Environment ${index + 1}`,
      composition: `Composition ${index + 1}`,
      consistency: "Keep the same traveler and wardrobe.",
      negative_prompt: "No malformed hands or extra people.",
      narration: `Line ${index + 1}`,
      sound_effects: [`SFX ${index + 1}`],
      characterRegistry: [],
    };
  });
  return {
    title: "Calm Resilience",
    duration_seconds: durationSeconds,
    aspect_ratio: "9:16",
    character_identity: "A traveler in a mustard raincoat with a navy backpack",
    visual_style: "Soft daylight in the same railway station",
    image_model: IMAGE_MODEL,
    scenes,
    end_card: endCardDuration
      ? {
          start: sceneDuration,
          end: durationSeconds,
          duration_seconds: endCardDuration,
          brand: "NomadGuard",
          cta: "Travel with confidence",
        }
      : null,
  };
}

test("cinematic storyboard accepts five independent 3-second scenes and a 1-second end card", () => {
  const board = storyboard();
  assert.deepEqual(mediaStoryboardSchema.parse(board), board);
});

test("cinematic storyboard accepts a configurable 15-second timeline without an end card", () => {
  const board = storyboard(15);
  assert.deepEqual(mediaStoryboardSchema.parse(board), board);
});

test("scene timeline scales to arbitrary configured duration in 3-second clips", () => {
  const timeline = createMediaSceneTimeline(18);
  assert.equal(timeline.length, 6);
  assert.deepEqual(
    timeline.map(({ start, end, duration_seconds }) => [
      start,
      end,
      duration_seconds,
    ]),
    [
      [0, 3, 3],
      [3, 6, 3],
      [6, 9, 3],
      [9, 12, 3],
      [12, 15, 3],
      [15, 18, 3],
    ],
  );
  const board = createDefaultMediaStoryboard(18);
  assert.equal(board.scenes.length, 6);
  assert.equal(new Set(board.scenes.map((scene) => scene.camera)).size, 6);
  assert.equal(new Set(board.scenes.map((scene) => scene.composition)).size, 6);
});

test("legacy two-segment projects migrate to a valid dynamic 16-second storyboard", () => {
  const migrated = migrateMediaStoryboard(
    {
      title: "Legacy spot",
      duration_seconds: 16,
      reference_image: { prompt: "Same traveler, mustard raincoat" },
      segments: [
        {
          start: 0,
          end: 8,
          model: VIDEO_MODEL,
          prompt: "The traveler notices a delay.",
          narration: "Plans can change.",
        },
        {
          start: 8,
          end: 16,
          model: H3_VIDEO_MODEL,
          prompt: "The traveler finds a new route.",
          narration: "Move forward with confidence.",
        },
      ],
      cta: "Travel with confidence",
    },
    16,
  );
  assert.ok(migrated);
  assert.equal(migrated.scenes.length, 5);
  assert.equal(
    migrated.scenes[0]?.reference_prompt,
    "Same traveler, mustard raincoat",
  );
  assert.equal(migrated.scenes[0]?.prompt, "The traveler notices a delay.");
  assert.equal(migrated.scenes[3]?.model, H3_VIDEO_MODEL);
  assert.equal(migrated.end_card?.duration_seconds, 1);
  assert.equal(migrated.end_card?.cta, "Travel with confidence");
  assert.equal(mediaStoryboardSchema.safeParse(migrated).success, true);
});

test("cinematic storyboard accepts Hailuo H3 for every scene", () => {
  const board = storyboard();
  const h3Board = {
    ...board,
    scenes: board.scenes.map((scene) => ({ ...scene, model: H3_VIDEO_MODEL })),
  };
  assert.deepEqual(mediaStoryboardSchema.parse(h3Board), h3Board);
});

test("cinematic storyboard rejects gaps, overlaps and duration mismatches", () => {
  const board = storyboard();
  const [first, ...rest] = board.scenes;
  assert.equal(
    mediaStoryboardSchema.safeParse({ ...board, duration_seconds: 17 }).success,
    false,
  );
  assert.equal(
    mediaStoryboardSchema.safeParse({
      ...board,
      scenes: [rest[0], first, ...rest.slice(1)],
    }).success,
    false,
  );
  assert.equal(
    mediaStoryboardSchema.safeParse({
      ...board,
      scenes: [{ ...first, end: first.end + 1 }, ...rest],
    }).success,
    false,
  );
});

test("cinematic storyboard only reuses a previous frame when continuity is explicit", () => {
  const board = storyboard();
  assert.equal(
    mediaStoryboardSchema.safeParse({
      ...board,
      scenes: board.scenes.map((scene, index) =>
        index === 0
          ? { ...scene, reference_mode: "previous_scene_last_frame" }
          : scene,
      ),
    }).success,
    false,
  );
  const [first, second, ...rest] = board.scenes;
  const continuous = {
    ...board,
    scenes: [
      first,
      { ...second, reference_mode: "previous_scene_last_frame" },
      ...rest,
    ],
  };
  assert.deepEqual(mediaStoryboardSchema.parse(continuous), continuous);
});

test("each scene carries its own camera, environment, reference and negative prompt", () => {
  const board = storyboard();
  const [first, ...rest] = board.scenes;
  assert.equal(
    mediaStoryboardSchema.safeParse({
      ...board,
      scenes: [{ ...first, camera: "" }, ...rest],
    }).success,
    false,
  );
  assert.equal(
    mediaStoryboardSchema.safeParse({
      ...board,
      scenes: [{ ...first, reference_prompt: "" }, ...rest],
    }).success,
    false,
  );
});

test("cinematic storyboard enforces composed provider prompt limits", () => {
  const board = storyboard();
  const [first, ...rest] = board.scenes;
  assert.equal(
    mediaStoryboardSchema.safeParse({
      ...board,
      character_identity: "c".repeat(1000),
      visual_style: "s".repeat(1000),
      scenes: [
        {
          ...first,
          prompt: "p".repeat(1200),
          camera: "c".repeat(300),
          environment: "e".repeat(300),
          composition: "m".repeat(300),
          consistency: "i".repeat(300),
          negative_prompt: "n".repeat(300),
          narration: "v".repeat(300),
        },
        ...rest,
      ],
    }).success,
    false,
  );
});

test("media asset reference IDs remain constrained", () => {
  assert.equal(
    mediaReferenceJobIdSchema.safeParse("cmp_job_1234abcd").success,
    true,
  );
  assert.equal(
    mediaReferenceJobIdSchema.safeParse("not-a-provider-job").success,
    false,
  );
});

test("short native 3-second output schedules a measured continuation", () => {
  assert.equal(continuationRequestSeconds(3, 2.5625), 2);
  assert.equal(continuationRequestSeconds(3, 3), null);
});

test("the Mac Turbo checkpoint resolves the 8-bit MFLUX API alias", () => {
  const alias = {
    id: IMAGE_API_ALIAS,
    type: "image",
    engine: "mflux",
    available: true,
    quantization: "8-bit (cached pre-quantized)",
  };
  assert.equal(turboImageApiModel([alias]), IMAGE_API_ALIAS);
  assert.equal(
    turboImageApiModel([alias, { ...alias, id: IMAGE_MODEL }]),
    IMAGE_MODEL,
  );
  assert.equal(
    turboImageApiModel([{ ...alias, quantization: "4-bit" }]),
    undefined,
  );
  const board = storyboard();
  const parsed = mediaStoryboardSchema.parse({
    ...board,
    image_model: IMAGE_API_ALIAS,
  });
  assert.equal(parsed.image_model, IMAGE_MODEL);
});

test("checkpoint resume picks the first incomplete stage and preserves completed clips", () => {
  const board = mediaStoryboardSchema.parse(storyboard());
  const artifact = (passed: boolean) => ({
    jobId: "vid_job_12345678",
    url: "http://127.0.0.1:8080/api/media/asset/film/vid_job_12345678?proof=" + "a".repeat(64),
    sourceUrl: "http://127.0.0.1:8080/api/media/asset/film/vid_job_12345678",
    elapsedSeconds: 12,
    duration: 3,
    qa: {
      passed,
      attempts: 1,
      technical: { duration: 3, width: 1080, height: 1920, frameRate: 30, blackDuration: 0, frozenDuration: 0, failures: [] },
      visual: { passed, model: "test", issues: [], notes: "" },
    },
  });

  // Nothing generated yet: master reference first.
  assert.equal(nextIncompleteMediaStage(board, {}), "image");
  // Master reference done: scene 1 can generate against it.
  assert.equal(
    nextIncompleteMediaStage(board, { image: artifact(true) }),
    "scene_01",
  );
  // Scene 1 passed QA: scene 2 needs its own reference first.
  assert.equal(
    nextIncompleteMediaStage(board, {
      image: artifact(true),
      scene_01: artifact(true),
    }),
    "reference_scene_02",
  );
  // A QA-failed clip is the resume point (only that scene regenerates).
  assert.equal(
    nextIncompleteMediaStage(board, {
      image: artifact(true),
      scene_01: artifact(false),
    }),
    "scene_01",
  );
  // Everything passed: final export. A recorded export retry also resumes
  // at final even with no artifacts present.
  const allPassed = Object.fromEntries(
    board.scenes.map((scene) => [scene.id, artifact(true)]),
  );
  assert.equal(nextIncompleteMediaStage(board, allPassed), "final");
  assert.equal(nextIncompleteMediaStage(board, {}, "run-1"), "final");
});

test("legacy media boards migrate traveler IDs to consistent char_N IDs with defaults", () => {
  const legacy = storyboard() as unknown as Record<string, unknown>;
  const scenes = legacy.scenes as Record<string, unknown>[];
  const legacyPerson = { id: "traveler-01", description: "same traveler" };
  scenes[0] = { ...scenes[0], characterRegistry: [legacyPerson] };
  scenes[1] = { ...scenes[1], characterRegistry: [legacyPerson] };
  delete scenes[2]!.characterRegistry;
  const migrated = migrateMediaStoryboard(legacy, 16);
  assert.ok(migrated);
  assert.equal(migrated.scenes[0]!.characterRegistry[0]?.id, "char_01");
  assert.equal(migrated.scenes[1]!.characterRegistry[0]?.id, "char_01");
  assert.equal(
    migrated.scenes[0]!.characterRegistry[0]?.description,
    "same traveler",
  );
  assert.deepEqual(migrated.scenes[0]!.characterRegistry[0]?.appearance.hair, {
    type: "",
    style: "",
  });
  assert.deepEqual(migrated.scenes[2]!.characterRegistry, []);
  // Undefined / malformed boards degrade to null, never throw.
  assert.equal(migrateMediaStoryboard(undefined), null);
  assert.equal(migrateMediaStoryboard(null), null);
  assert.equal(migrateMediaStoryboard({ scenes: "nope" }), null);
});
