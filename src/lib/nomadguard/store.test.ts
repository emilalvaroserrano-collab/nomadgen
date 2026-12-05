import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeStudioProject, type StudioProject } from "./store.ts";

function legacyProject(): StudioProject {
  return {
    id: "legacy-1",
    name: "Legacy",
    briefText: "brief",
    duration: 12,
    aspectRatio: "9:16",
    strategy: null,
    storyboard: {
      title: "Old",
      duration: 3,
      aspectRatio: "9:16",
      visualStyle: "v",
      narration: "n",
      // Predates characterRegistry/continuityRules fields entirely.
      scenes: [
        {
          id: "scene-01",
          start: 0,
          end: 3,
          duration: 3,
          purpose: "hook",
          description: "d",
          camera: "c",
          lighting: "l",
          environment: "e",
          characterAction: "a",
          imagePrompt: "p",
          videoPrompt: "v",
          negativePrompt: "",
          voiceover: "",
          onScreenText: "",
          soundEffects: [],
          transition: "cut",
        },
      ],
    } as unknown as StudioProject["storyboard"],
    status: "planned",
    error: null,
    videoUrl: null,
    providerJobId: null,
    model: null,
    qa: null,
    referenceUrl: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

test("legacy project hydration repairs missing characterRegistry instead of crashing", () => {
  const repaired = normalizeStudioProject(legacyProject());
  assert.ok(repaired.storyboard);
  assert.deepEqual(repaired.storyboard.characterRegistry, []);
  assert.deepEqual(repaired.storyboard.continuityRules, []);
  assert.equal(repaired.storyboard.scenes.length, 1);
});

test("project with undefined storyboard stays undefined-safe", () => {
  const project = legacyProject();
  project.storyboard = undefined as unknown as StudioProject["storyboard"];
  const repaired = normalizeStudioProject(project);
  assert.equal(repaired.storyboard, null);
});

test("malformed storyboard degrades to null rather than throwing", () => {
  const project = legacyProject();
  project.storyboard = "broken" as unknown as StudioProject["storyboard"];
  const repaired = normalizeStudioProject(project);
  assert.equal(repaired.storyboard, null);
});
