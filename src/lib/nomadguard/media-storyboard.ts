import { z } from "zod";

export const IMAGE_MODEL = "flux2-klein-4b-mflux-q8";
export const IMAGE_API_ALIAS = "flux2-klein-4b";
export const VIDEO_MODEL = "ltx-2.5-q4";
export const H3_VIDEO_MODEL = "phosphene-h3";
export const VIDEO_SIZE = { width: 1080, height: 1920, fps: 30 };
export const LTX_VIDEO_SIZE = { width: 480, height: 832, fps: 24 };
export const H3_VIDEO_SIZE = { width: 576, height: 1024, fps: 24 };

const content = z.string().trim().min(1).max(2000);
export const mediaReferenceJobIdSchema = z
  .string()
  .regex(/^(img|vid|cmp)_job_[a-f0-9]{8}$/);
/**
 * Character registry for storyboard continuity.
 * Enables defining consistent character identity across all scenes.
 * (Defined above mediaSceneSchema: referencing it in the scene schema
 * before this const initializes throws a TDZ ReferenceError at import.)
 */
export const characterCharacterSchema = z.object({
  id: z.string().regex(/^char_[0-9]+$/),
  name: content.max(100),
  description: content.max(500),
  ageRange: content.max(30),
  demographics: z.array(content.max(200)).default([]),
  appearance: z.object({
    gender: z.enum(["male", "female", "non-binary"]).optional(),
    ageGroup: z.string().max(40).optional(),
    hair: z.object({
      type: z.string().max(50).optional(),
      style: z.string().max(50).optional(),
    }),
    features: z.object({
      eyes: z.string().max(50).optional(),
      skinTone: z.string().max(50).optional(),
    }),
    clothing: z.object({
      items: z.array(content.max(80)).default([]),
      style: content.max(100).optional(),
    }),
  }),
  signatureProps: z.array(content.max(60)).default([]),
  backgroundContext: content.max(200).optional(),
});

export type CharacterCharacter = z.infer<typeof characterCharacterSchema>;

const mediaSceneSchema = z.object({
  id: z.string().regex(/^scene_[0-9]{2}$/),
  start: z.number().finite().min(0).max(60),
  end: z.number().finite().min(1).max(60),
  duration_seconds: z.number().finite().min(1).max(30),
  model: z.enum([VIDEO_MODEL, H3_VIDEO_MODEL]),
  reference_mode: z.enum(["independent", "previous_scene_last_frame"]),
  reference_prompt: content,
  prompt: content,
  camera: content.max(500),
  environment: content.max(500),
  composition: content.max(500),
  consistency: content.max(500),
  negative_prompt: content.max(1000),
  narration: z.string().trim().max(500),
  sound_effects: z.array(z.string().trim().min(1).max(200)).max(5),
  characterRegistry: z.array(characterCharacterSchema).default([]),
});

export const mediaStoryboardSchema = z
  .object({
    title: content,
    duration_seconds: z.number().int().min(1).max(60),
    aspect_ratio: z.literal("9:16"),
    character_identity: content,
    visual_style: content,
    image_model: z.union([
      z.literal(IMAGE_MODEL),
      z.literal(IMAGE_API_ALIAS).transform(() => IMAGE_MODEL),
    ]),
    scenes: z.array(mediaSceneSchema).min(1).max(20),
    end_card: z
      .object({
        start: z.number().finite().min(0).max(60),
        end: z.number().finite().min(1).max(60),
        duration_seconds: z.literal(1),
        brand: content.max(100),
        cta: content.max(200),
      })
      .nullable(),
  })
  .superRefine((board, context) => {
    const sceneEnd =
      board.duration_seconds - (board.end_card?.duration_seconds ?? 0);
    if (board.duration_seconds === 16 && !board.end_card) {
      context.addIssue({
        code: "custom",
        path: ["end_card"],
        message:
          "A 16-second advertisement requires a 1-second branded end card.",
      });
    }
    if (board.end_card) {
      if (
        board.end_card.start !== sceneEnd ||
        board.end_card.end !== board.duration_seconds
      ) {
        context.addIssue({
          code: "custom",
          path: ["end_card"],
          message: "The end card must fill the final second of the timeline.",
        });
      }
    }

    const sceneIds = new Set<string>();
    const cameraSet = new Set<string>();
    const compositionSet = new Set<string>();
    let cursor = 0;
    board.scenes.forEach((scene, index) => {
      if (sceneIds.has(scene.id)) {
        context.addIssue({
          code: "custom",
          path: ["scenes", index, "id"],
          message: "Scene IDs must be unique.",
        });
      }
      sceneIds.add(scene.id);
      if (
        Math.abs(scene.start - cursor) > 0.001 ||
        Math.abs(scene.end - scene.start - scene.duration_seconds) > 0.001
      ) {
        context.addIssue({
          code: "custom",
          path: ["scenes", index],
          message:
            "Scenes must be chronological, contiguous and match their duration.",
        });
      }
      cursor = scene.end;
      if (index === 0 && scene.reference_mode === "previous_scene_last_frame") {
        context.addIssue({
          code: "custom",
          path: ["scenes", index, "reference_mode"],
          message: "The opening scene cannot reuse a previous scene's frame.",
        });
      }
      const camera = scene.camera.trim().toLowerCase();
      const composition = scene.composition.trim().toLowerCase();
      if (cameraSet.has(camera)) {
        context.addIssue({
          code: "custom",
          path: ["scenes", index, "camera"],
          message: "Give each scene a distinct camera angle or movement.",
        });
      }
      if (compositionSet.has(composition)) {
        context.addIssue({
          code: "custom",
          path: ["scenes", index, "composition"],
          message: "Give each scene a distinct composition.",
        });
      }
      cameraSet.add(camera);
      compositionSet.add(composition);
      const composed =
        scene.prompt.length +
        scene.camera.length +
        scene.environment.length +
        scene.composition.length +
        scene.consistency.length +
        scene.negative_prompt.length +
        board.character_identity.length +
        board.visual_style.length +
        scene.narration.length;
      if (composed > 4000) {
        context.addIssue({
          code: "custom",
          path: ["segments", index, "prompt"],
          message:
            "The video prompt and scene instructions exceed the provider's 4,000-character limit.",
        });
      }
    });
    if (Math.abs(cursor - sceneEnd) > 0.001) {
      context.addIssue({
        code: "custom",
        path: ["scenes"],
        message: "Scene durations must fill the timeline before the end card.",
      });
    }
  });

export type MediaStoryboard = z.infer<typeof mediaStoryboardSchema>;

export function createMediaSceneTimeline(
  sceneDurationSeconds: number,
  clipDurationSeconds = 3,
) {
  if (
    !Number.isInteger(sceneDurationSeconds) ||
    sceneDurationSeconds < 1 ||
    sceneDurationSeconds > 60 ||
    !Number.isFinite(clipDurationSeconds) ||
    clipDurationSeconds < 1 ||
    clipDurationSeconds > 30
  ) {
    throw new RangeError(
      "Scene and clip durations are outside supported limits.",
    );
  }
  const scenes: {
    id: string;
    start: number;
    end: number;
    duration_seconds: number;
  }[] = [];
  for (
    let start = 0;
    start < sceneDurationSeconds;
    start += clipDurationSeconds
  ) {
    const end = Math.min(start + clipDurationSeconds, sceneDurationSeconds);
    scenes.push({
      id: `scene_${String(scenes.length + 1).padStart(2, "0")}`,
      start,
      end,
      duration_seconds: end - start,
    });
  }
  return scenes;
}

export function createDefaultMediaStoryboard(
  durationSeconds = 16,
): MediaStoryboard {
  if (
    !Number.isInteger(durationSeconds) ||
    durationSeconds < 1 ||
    durationSeconds > 60
  ) {
    throw new RangeError(
      "Storyboard duration must be an integer from 1 to 60 seconds.",
    );
  }
  const endCardDuration = durationSeconds === 16 ? 1 : 0;
  const timeline = createMediaSceneTimeline(durationSeconds - endCardDuration);
  const directions = [
    [
      "Hook",
      "A surprising but believable visual action",
      "Wide low angle with a short push-in",
      "Hero enters from frame-left into open platform space",
    ],
    [
      "Problem",
      "The traveler notices a specific disruption",
      "Over-shoulder medium shot with a gentle pan",
      "Departure information sits over the traveler's near shoulder",
    ],
    [
      "Escalation",
      "A brief moment of uncertainty, shown through a readable gesture",
      "Tight profile close-up with a controlled tilt",
      "Face held on the right third against soft station bokeh",
    ],
    [
      "Solution",
      "The traveler uses the product and regains composure",
      "Clean side-on medium shot with a lateral slide",
      "Phone and face share the frame without obscuring either",
    ],
    [
      "Benefit",
      "The traveler continues confidently toward the next step",
      "Centered hero shot with a subtle pull-back",
      "Balanced centered figure with a clear view into the terminal",
    ],
    [
      "Reassurance",
      "The traveler pauses and makes a calm, decisive choice",
      "High-angle wide shot with a slow tilt down",
      "Traveler anchored in the lower-right with uncluttered negative space",
    ],
    [
      "Clarity",
      "The traveler reads the updated travel information",
      "Eye-level medium close-up with a short rack focus",
      "Sharp phone in foreground and traveler readable behind it",
    ],
    [
      "Momentum",
      "The traveler turns toward the correct platform",
      "Three-quarter tracking shot moving left to right",
      "Leading lines guide the eye toward the destination",
    ],
    [
      "Control",
      "The traveler steadies a carry-on and checks the route",
      "Low shoulder-height slider move from right to left",
      "Carry-on frames the lower edge while the face stays clear",
    ],
    [
      "Confidence",
      "The traveler relaxes their shoulders and smiles naturally",
      "Eye-level close-up with a restrained arc",
      "Face framed by soft window light and uncluttered background",
    ],
    [
      "Preparation",
      "The traveler checks a phone notification without rushing",
      "Wide profile shot with a measured dolly-in",
      "Traveler placed in the left third with terminal depth behind",
    ],
    [
      "Decision",
      "The traveler pockets the phone and changes direction",
      "Medium front three-quarter shot with a short pan",
      "A clean diagonal separates the traveler from the platform",
    ],
    [
      "Relief",
      "The traveler exhales and looks toward the gate",
      "Close over-shoulder shot with a gentle pull focus",
      "Shoulder foreground leads to a relaxed face in focus",
    ],
    [
      "Progress",
      "The traveler rolls forward at a natural walking pace",
      "Long-lens medium shot with a smooth parallel track",
      "Background compresses while the traveler remains distinct",
    ],
    [
      "Trust",
      "The traveler confirms the next step on the phone",
      "Top-front medium shot with a subtle push-in",
      "Phone sits low in frame with eyes unobstructed",
    ],
    [
      "Direction",
      "The traveler follows a clear sign through the concourse",
      "Wide lateral pan that settles on the traveler",
      "Sign and subject occupy separate readable thirds",
    ],
    [
      "Poise",
      "The traveler takes one grounded step and looks ahead",
      "Low three-quarter medium shot with a short pedestal move",
      "Strong vertical lines frame the traveler without distortion",
    ],
    [
      "Ease",
      "The traveler adjusts the backpack and continues calmly",
      "Rear three-quarter follow shot with stabilized motion",
      "Backpack silhouette is clear and the path opens ahead",
    ],
    [
      "Resolution",
      "The traveler arrives at the gate with composed posture",
      "Wide establishing shot with a slow forward dolly",
      "Gate environment is legible while the traveler remains the hero",
    ],
    [
      "Brand moment",
      "The traveler stops in soft light and faces the next journey",
      "Front medium shot with a gentle crane settle",
      "Open headroom leaves clean space for a post-production brand overlay",
    ],
  ] as const;
  const scenes = timeline.map((time, index) => {
    const [purpose, action, camera, composition] =
      directions[index % directions.length]!;
    return {
      ...time,
      model: VIDEO_MODEL,
      reference_mode: "independent" as const,
      reference_prompt: `${action}; preserve the same hero identity, wardrobe and product.`,
      prompt: action,
      camera,
      environment:
        "A practical, recognizable travel setting with consistent natural light.",
      composition: `${purpose}: ${composition}.`,
      consistency:
        "Keep the exact same traveler, face, wardrobe, props and product.",
      negative_prompt:
        "No malformed hands, extra limbs, duplicate people, distorted faces or duplicated objects.",
      narration: "",
      sound_effects: [],
    };
  });
  return mediaStoryboardSchema.parse({
    title: "NomadGuard cinematic advertisement",
    duration_seconds: durationSeconds,
    aspect_ratio: "9:16",
    character_identity:
      "A frequent traveler with a consistent face, hairstyle, outfit and signature carry-on.",
    visual_style:
      "Photoreal cinematic commercial with natural real-time movement and believable lighting.",
    image_model: IMAGE_MODEL,
    scenes,
    end_card: endCardDuration
      ? {
          start: durationSeconds - 1,
          end: durationSeconds,
          duration_seconds: 1,
          brand: "NomadGuard",
          cta: "Travel with confidence",
        }
      : null,
  });
}

/**
 * Repair character registries on a persisted media board before schema
 * validation: missing registries become [], missing appearance fields get
 * schema defaults, and legacy IDs (`traveler-01`) are remapped to
 * consistent `char_NN` IDs across all scenes (same person, same new ID).
 */
export function normalizeMediaCharacterRegistries(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const board = value as Record<string, unknown>;
  if (!Array.isArray(board.scenes)) return value;
  const strList = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((item): item is string => typeof item === "string") : [];
  const asRecord = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  const used = new Set<string>();
  for (const scene of board.scenes) {
    const registry = asRecord(scene).characterRegistry;
    if (!Array.isArray(registry)) continue;
    for (const person of registry) {
      const id = asRecord(person).id;
      if (typeof id === "string" && /^char_[0-9]+$/.test(id)) used.add(id);
    }
  }
  let counter = 1;
  const nextId = () => {
    while (used.has(`char_${String(counter).padStart(2, "0")}`)) counter++;
    const id = `char_${String(counter++).padStart(2, "0")}`;
    used.add(id);
    return id;
  };
  const idMap = new Map<string, string>();
  const mapId = (raw: unknown): string => {
    if (typeof raw === "string" && /^char_[0-9]+$/.test(raw)) return raw;
    const key = typeof raw === "string" && raw ? raw : "";
    if (!idMap.has(key)) idMap.set(key, nextId());
    return idMap.get(key)!;
  };
  const scenes = board.scenes.map((scene) => {
    if (!scene || typeof scene !== "object" || Array.isArray(scene)) return scene;
    const record = scene as Record<string, unknown>;
    const registry = Array.isArray(record.characterRegistry)
      ? record.characterRegistry
      : [];
    return {
      ...record,
      characterRegistry: registry.map((person) => {
        const o = asRecord(person);
        const appearance = asRecord(o.appearance);
        const hair = asRecord(appearance.hair);
        const features = asRecord(appearance.features);
        const clothing = asRecord(appearance.clothing);
        const gender = appearance.gender;
        const nonBlank = (v: unknown) =>
          typeof v === "string" && v.trim() ? v.trim() : "";
        return {
          id: mapId(o.id),
          // content fields require min(1): repair blanks with defaults
          // instead of failing the whole board parse.
          name: nonBlank(o.name) || "Traveler",
          description: nonBlank(o.description) || "Traveler character",
          ageRange: nonBlank(o.ageRange) || "Unspecified",
          demographics: strList(o.demographics).filter((item) => item.trim()),
          appearance: {
            ...(gender === "male" || gender === "female" || gender === "non-binary"
              ? { gender }
              : {}),
            ...(typeof appearance.ageGroup === "string"
              ? { ageGroup: appearance.ageGroup }
              : {}),
            hair: {
              type: typeof hair.type === "string" ? hair.type : "",
              style: typeof hair.style === "string" ? hair.style : "",
            },
            features: {
              eyes: typeof features.eyes === "string" ? features.eyes : "",
              skinTone:
                typeof features.skinTone === "string" ? features.skinTone : "",
            },
            clothing: {
              items: strList(clothing.items),
              ...(typeof clothing.style === "string"
                ? { style: clothing.style }
                : {}),
            },
          },
          signatureProps: strList(o.signatureProps).filter((item) =>
            item.trim(),
          ),
          ...(typeof o.backgroundContext === "string"
            ? { backgroundContext: o.backgroundContext }
            : {}),
        };
      }),
    };
  });
  return { ...board, scenes };
}

export function migrateMediaStoryboard(
  value: unknown,
  fallbackDuration = 16,
): MediaStoryboard | null {
  const parsed = mediaStoryboardSchema.safeParse(
    normalizeMediaCharacterRegistries(value),
  );
  if (parsed.success) return parsed.data;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const legacy = value as Record<string, unknown>;
  if (!Array.isArray(legacy.segments)) return null;
  const duration =
    typeof legacy.duration_seconds === "number" &&
    Number.isInteger(legacy.duration_seconds) &&
    legacy.duration_seconds >= 1 &&
    legacy.duration_seconds <= 60
      ? legacy.duration_seconds
      : fallbackDuration;
  const fresh = createDefaultMediaStoryboard(duration);
  const legacySegments = legacy.segments.filter(
    (segment): segment is Record<string, unknown> =>
      Boolean(segment) &&
      typeof segment === "object" &&
      !Array.isArray(segment),
  );
  const segmentFor = (
    scene: MediaStoryboard["scenes"][number],
    index: number,
  ) =>
    legacySegments.find((segment) => {
      const start = segment.start;
      const end = segment.end;
      return (
        typeof start === "number" &&
        typeof end === "number" &&
        scene.start < end &&
        scene.end > start
      );
    }) ?? legacySegments[Math.min(index, legacySegments.length - 1)];
  const asText = (
    source: Record<string, unknown>,
    key: string,
    fallback: string,
  ) =>
    typeof source[key] === "string" && source[key].trim()
      ? source[key].trim()
      : fallback;
  const image = legacy.reference_image;
  const imagePrompt =
    image && typeof image === "object" && !Array.isArray(image)
      ? asText(image as Record<string, unknown>, "prompt", "")
      : "";
  const scenes = fresh.scenes.map((scene, index) => {
    const old = segmentFor(scene, index);
    if (!old) return scene;
    const model = old.model === H3_VIDEO_MODEL ? H3_VIDEO_MODEL : VIDEO_MODEL;
    const negative =
      typeof old.negative_prompt === "string"
        ? old.negative_prompt
        : typeof legacy.negative_prompt === "string"
          ? legacy.negative_prompt
          : scene.negative_prompt;
    return {
      ...scene,
      model,
      reference_prompt:
        index === 0 && imagePrompt
          ? imagePrompt.slice(0, 2000)
          : scene.reference_prompt,
      prompt: asText(old, "prompt", scene.prompt).slice(0, 2000),
      narration: asText(old, "narration", scene.narration).slice(0, 500),
      negative_prompt: negative.slice(0, 1000) || scene.negative_prompt,
      ...(Array.isArray(old.characterRegistry)
        ? { characterRegistry: old.characterRegistry }
        : {}),
    };
  });
  const endCard = fresh.end_card
    ? {
        ...fresh.end_card,
        brand:
          typeof legacy.brand === "string"
            ? legacy.brand.trim().slice(0, 100) || fresh.end_card.brand
            : fresh.end_card.brand,
        cta:
          typeof legacy.cta === "string"
            ? legacy.cta.trim().slice(0, 200) || fresh.end_card.cta
            : fresh.end_card.cta,
      }
    : null;
  const migrated = {
    ...fresh,
    title: asText(legacy, "title", fresh.title).slice(0, 2000),
    character_identity: asText(
      legacy,
      "character_identity",
      fresh.character_identity,
    ).slice(0, 2000),
    visual_style: asText(legacy, "visual_style", fresh.visual_style).slice(
      0,
      2000,
    ),
    scenes,
    end_card: endCard,
  };
  const result = mediaStoryboardSchema.safeParse(
    normalizeMediaCharacterRegistries(migrated),
  );
  return result.success ? result.data : null;
}

export const mediaStoryboardFormat = createDefaultMediaStoryboard();

export function continuationRequestSeconds(
  targetSeconds: number,
  measuredSeconds: number,
): number | null {
  if (
    !Number.isFinite(targetSeconds) ||
    !Number.isFinite(measuredSeconds) ||
    targetSeconds <= 0 ||
    measuredSeconds < 0
  ) {
    throw new RangeError("Video durations must be finite and non-negative.");
  }
  const remaining = targetSeconds - measuredSeconds;
  return remaining <= 0.001
    ? null
    : Math.min(16, Math.max(1, Math.ceil(remaining) + 1));
}

export type MediaStage = MediaStageKey;

export type MediaVisualQa = {
  passed: boolean;
  model: string | null;
  issues: string[];
  notes: string;
};

export type MediaSceneQa = {
  passed: boolean;
  attempts: number;
  technical: {
    duration: number;
    width: number;
    height: number;
    frameRate: number;
    blackDuration: number;
    frozenDuration: number;
    failures: string[];
  };
  visual: MediaVisualQa;
};

export type MediaLogEntry = {
  at: string;
  stage: MediaStageKey;
  sceneId?: string;
  event: "started" | "completed" | "retry" | "failed" | "qa";
  message: string;
};

export type MediaStageKey =
  "image" | "final" | `scene_${string}` | `reference_scene_${string}`;

export type MediaPreset = "native" | "trim" | "verify" | "disabled";

export type MediaArtifact = {
  jobId: string;
  sceneId?: string;
  providerJobId?: string;
  url: string;
  sourceUrl: string;
  elapsedSeconds: number | null;
  duration?: number;
  sourceDuration?: number;
  width?: number;
  height?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  frameRate?: number;
  sourceFrameRate?: number;
  upscaled?: boolean;
  referenceJobId?: string;
  referenceAssetId?: string;
  clipJobIds?: string[];
  hasAudio?: boolean;
  qa?: MediaSceneQa;
};

/**
 * The first stage that is not already complete: a scene whose QA failed, a
 * scene with no artifact yet (its reference first when the scene needs
 * one), or the final export once every scene passed QA. Used by Continue
 * Process and the autonomous production loop so retries only regenerate
 * what is actually missing — completed clips are preserved.
 */
export function nextIncompleteMediaStage(
  board: MediaStoryboard,
  artifacts: Partial<Record<MediaStageKey, MediaArtifact>>,
  exportRetryId?: string | null,
): MediaStageKey | null {
  if (exportRetryId) return "final";
  for (let index = 0; index < board.scenes.length; index++) {
    const scene = board.scenes[index]!;
    const asset = artifacts[scene.id as MediaStageKey];
    if (asset?.qa && !asset.qa.passed) return scene.id as MediaStageKey;
    if (asset) continue;
    if (scene.reference_mode === "previous_scene_last_frame" && index > 0) {
      return scene.id as MediaStageKey;
    }
    const reference =
      artifacts[`reference_${scene.id}` as MediaStageKey] ??
      (index === 0 ? artifacts.image : undefined);
    if (!reference) {
      return index === 0
        ? "image"
        : (`reference_${scene.id}` as MediaStageKey);
    }
    return scene.id as MediaStageKey;
  }
  return board.scenes.every(
    (scene) => artifacts[scene.id as MediaStageKey]?.qa?.passed,
  )
    ? "final"
    : null;
}

export type MediaJob = {
  id: string;
  status: string;
  provider?: "mac" | "phosphene";
  model?: string;
  progress?: number | null;
  current_step?: number | null;
  total_steps?: number | null;
  elapsed_seconds?: number | null;
  output_url?: string | null;
  duration_seconds?: number | null;
  width?: number | null;
  height?: number | null;
  error?: string | null;
};

export type MediaRun = {
  id: string;
  status: "running" | "cancelling" | "complete" | "failed" | "cancelled";
  stage: MediaStageKey;
  sceneIndex?: number;
  sceneCount?: number;
  job: MediaJob | null;
  artifacts: Partial<Record<MediaStageKey, MediaArtifact>>;
  jobIds: string[];
  logs: MediaLogEntry[];
  error: string | null;
};

export type MediaInfo = {
  health: { status: string; server: string; gpu_busy: boolean };
  resources: {
    free_percent: number;
    pressure_level: string;
    sufficient: boolean;
    gpu_max_concurrent_jobs: number;
    gpu_busy: boolean;
    active_job: string | null;
    queue_len: number;
  };
  models: {
    id: string;
    type: string;
    engine: string;
    available: boolean;
    quantization?: string | null;
  }[];
  phosphene?: {
    configured: boolean;
    available: boolean;
    part_seconds: number | null;
    gpu_busy: boolean;
    queue_len: number;
    error: string | null;
  };
  streaming: boolean;
  preset: MediaPreset;
};

export function turboImageApiModel(
  models: MediaInfo["models"],
): string | undefined {
  const images = models.filter(
    (model) => model.type === "image" && model.available,
  );
  return (
    images.find((model) => model.id === IMAGE_MODEL)?.id ??
    images.find(
      (model) =>
        model.id === IMAGE_API_ALIAS &&
        model.engine === "mflux" &&
        /^8-bit\b/i.test(model.quantization ?? ""),
    )?.id
  );
}

