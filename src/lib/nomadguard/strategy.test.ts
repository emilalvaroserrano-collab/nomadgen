import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  composeCommercialVideoPrompt,
  extractJson,
  identityLine,
  normalizePersistedStoryboard,
  normalizePlan,
  normalizeStoryboard,
} from "./strategy.ts";
import type { StoryboardInput } from "./schemas.ts";
import { readOllamaChatStream } from "./ollama.ts";

const demoStrategy = JSON.parse(
  readFileSync(
    new URL("../../../public/demo/strategy.json", import.meta.url),
    "utf8",
  ),
);
const demoStory = JSON.parse(
  readFileSync(
    new URL("../../../public/demo/storyboard.json", import.meta.url),
    "utf8",
  ),
);

test("Ollama Cloud stream reader joins content across split NDJSON chunks", async () => {
  const encoder = new TextEncoder();
  const streamText = [
    JSON.stringify({ message: { content: '{"status":' }, done: false }),
    JSON.stringify({ message: { content: '"completed"}' }, done: true }),
  ].join("\n");
  const split = 37;
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(streamText.slice(0, split)));
        controller.enqueue(encoder.encode(streamText.slice(split)));
        controller.close();
      },
    }),
  );
  assert.equal(await readOllamaChatStream(response), '{"status":"completed"}');
});

test("the produced plan has three angles, a selected concept, and a 12 second storyboard", () => {
  const plan = normalizePlan({ ...demoStrategy, storyboard: demoStory });
  assert.ok(plan.strategy.angles.length >= 3);
  assert.ok(
    plan.strategy.angles.some(
      (angle) => angle.id === plan.strategy.selectedAngleId,
    ),
  );
  const sum = plan.storyboard.scenes.reduce(
    (total, scene) => total + scene.duration,
    0,
  );
  assert.equal(sum, plan.storyboard.duration);
});

test("standalone storyboard normalization validates timing and adds the identity lock to still prompts", () => {
  const storyboard = normalizeStoryboard(demoStory);
  assert.equal(storyboard.scenes.length, demoStory.scenes.length);
  assert.match(storyboard.scenes[0]?.imagePrompt ?? "", /IDENTITY LOCK/);
  assert.throws(() => normalizeStoryboard({ ...demoStory, scenes: [] }));
});

test("malformed model text is repaired when it is fenced JSON", () => {
  const payload = { ...demoStrategy, storyboard: demoStory };
  const wrapped =
    "Here is the plan:\n```json\n" + JSON.stringify(payload) + "\n```";
  const plan = normalizePlan(extractJson(wrapped));
  assert.equal(plan.strategy.selectedAngleId, demoStrategy.selectedAngleId);
});

test("a plan with the wrong duration total is rejected", () => {
  const broken = {
    ...demoStrategy,
    storyboard: {
      ...demoStory,
      scenes: demoStory.scenes.map((scene: { duration: number }) => ({
        ...scene,
        duration: 1,
      })),
    },
  };
  assert.throws(() => normalizePlan(broken), /duration/i);
});

test("every still prompt keeps the same character, and the lock is not repeated", () => {
  const plan = normalizePlan({ ...demoStrategy, storyboard: demoStory });
  for (const scene of plan.storyboard.scenes) {
    assert.match(scene.imagePrompt, /IDENTITY LOCK/);
    assert.match(scene.imagePrompt, /low bun/);
  }
  const again = normalizePlan({
    ...plan.strategy,
    storyboard: plan.storyboard,
  });
  assert.equal(
    again.storyboard.scenes[0]?.imagePrompt,
    plan.storyboard.scenes[0]?.imagePrompt,
  );
  const video = composeCommercialVideoPrompt(plan.storyboard);
  assert.match(video, /IDENTITY LOCK/);
  assert.match(video, /sand wool coat/);
  assert.equal(video.split("IDENTITY LOCK").length, 2);
});

test("the identity line falls back when no character is described", () => {
  const fallback = "one specific traveler, with the same face, hair, and clothing in every frame";
  assert.equal(identityLine(), fallback);
  assert.equal(
    identityLine({ characterRegistry: [] } as unknown as StoryboardInput),
    fallback,
  );
});

test("commercial prompt composition tolerates a storyboard without a character registry", () => {
  const board = {
    characterRegistry: [],
    scenes: [
      {
        id: "scene-01",
        start: 0,
        end: 3,
        duration: 3,
        purpose: "hook",
        description: "Close on the departure board.",
        camera: "Push-in",
        lighting: "Terminal light",
        environment: "Airport terminal",
        characterAction: "She looks up.",
        imagePrompt: "A traveler at the gate.",
        videoPrompt: "The traveler looks up.",
        negativePrompt: "Cartoon.",
        voiceover: "",
        onScreenText: "",
        soundEffects: [],
        transition: "cut",
      },
    ],
  } as unknown as StoryboardInput;
  const video = composeCommercialVideoPrompt(board);
  assert.match(video, /IDENTITY LOCK/);
  assert.match(video, /one specific traveler/);
});

test("legacy persisted storyboard without characterRegistry is repaired, not crashed on", () => {
  const legacy = {
    title: "Legacy",
    duration: 3,
    aspectRatio: "9:16",
    visualStyle: "v",
    narration: "n",
    scenes: [
      {
        id: "scene-01", start: 0, end: 3, duration: 3, purpose: "hook",
        description: "d", camera: "c", lighting: "l", environment: "e",
        characterAction: "a", imagePrompt: "p", videoPrompt: "v",
        negativePrompt: "", voiceover: "", onScreenText: "",
        soundEffects: [], transition: "cut",
      },
    ],
  };
  const repaired = normalizePersistedStoryboard(legacy);
  assert.ok(repaired);
  assert.deepEqual(repaired.characterRegistry, []);
  assert.deepEqual(repaired.continuityRules, []);
  assert.equal(repaired.scenes.length, 1);
  // Partial registry entries survive with defaults applied.
  const partial = normalizePersistedStoryboard({
    ...legacy,
    characterRegistry: [{ description: "same traveler" }],
    continuityRules: ["same coat"],
  });
  assert.deepEqual(partial?.characterRegistry, [
    { id: "traveler-01", description: "same traveler" },
  ]);
  assert.deepEqual(partial?.continuityRules, ["same coat"]);
  // Non-object payloads degrade to null instead of throwing.
  assert.equal(normalizePersistedStoryboard(undefined), null);
  assert.equal(normalizePersistedStoryboard("nope"), null);
});

test("normalizeStoryboard defaults missing characterRegistry instead of rejecting the plan", () => {
  const withoutRegistry = { ...demoStory } as Record<string, unknown>;
  delete withoutRegistry.characterRegistry;
  delete withoutRegistry.continuityRules;
  const normalized = normalizeStoryboard(withoutRegistry);
  assert.deepEqual(normalized.characterRegistry, []);
  assert.deepEqual(normalized.continuityRules, []);
});
