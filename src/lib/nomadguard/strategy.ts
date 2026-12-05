import {
  strategySchema,
  storyboardSchema,
  type StoryboardInput,
  type StrategyInput,
} from "./schemas.ts";
import { readOllamaChatStream } from "./ollama.ts";
import { CREATIVE_STRATEGY_MODEL } from "./models.ts";

export type Plan = { strategy: StrategyInput; storyboard: StoryboardInput };

const LOCK = "IDENTITY LOCK";

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced?.[1] ?? trimmed).trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start)
      return JSON.parse(body.slice(start, end + 1));
    throw new Error("Model response was not valid JSON.");
  }
}

export interface CreativeAngle {
  id: string;
  name: string;
  target_emotion: string;
  audience_insight: string;
  hook: string;
  concept: string;
  narrative: string;
  product_integration: string;
  cta: string;
  scores: {
    hook_strength: number;
    audience_relevance: number;
    emotional_engagement: number;
    brand_alignment: number;
    conversion_potential: number;
    production_feasibility: number;
    weighted_total: number;
  };
}

export interface ProductionHandoff {
  creative_direction: string;
  visual_style: string;
  narrative_structure: string;
  character_consistency: string;
  emotional_progression: string;
  brand_integration: string;
  audio_direction: string;
  cta_placement: string;
  duration_seconds: number;
  aspect_ratio: string;
  next_agent: string;
}

export interface CreativeStrategyOutput {
  status: "completed";
  brief_analysis: {
    brand: string;
    target_audience: string;
    core_problem: string;
    value_proposition: string;
    marketing_objective: string;
    audience_insight: string;
    assumptions: string[];
  };
  angles: CreativeAngle[];
  selected_concept: {
    angle_id: string;
    name: string;
    selection_reason: string;
    audience_insight: string;
    social_performance_rationale: string;
    retention_strategy: string;
    conversion_strategy: string;
    competitive_differentiation: string;
    potential_risks: string[];
    validation_hypothesis: string;
  };
  production_handoff: ProductionHandoff;
}

const CREATIVE_STRATEGY_SYSTEM_PROMPT = `SYSTEM PROMPT — CREATIVE STRATEGY AGENT

ROLE:
You are a Senior AI Creative Strategist specializing in
performance marketing, consumer psychology, brand positioning,
and short-form social media advertising.

OBJECTIVE:
Transform a marketing brief into three distinct, compelling
creative advertising angles. Evaluate each angle and
autonomously select the strongest concept for production.

INPUT:
Accept a marketing brief containing:
- Brand name
- Product or service
- Target audience
- Customer pain points
- Core marketing message
- Brand identity and tone
- Advertising objective
- Target platform
- Video duration
- Creative constraints

EXECUTION WORKFLOW:

STEP 1 — ANALYZE MARKETING BRIEF
- Identify the core customer problem.
- Determine audience motivations and emotional triggers.
- Extract the primary value proposition.
- Identify potential purchase objections.
- Understand the intended brand perception.
- Distinguish provided facts from inferred audience insights.

STEP 2 — GENERATE CREATIVE ANGLES
Generate exactly three genuinely different advertising angles.

Each angle must contain:
- Unique creative name.
- Primary target emotion.
- Audience psychological insight.
- Attention-grabbing hook within the first 1–3 seconds.
- Original advertising concept.
- Narrative progression.
- Product or service integration.
- Clear call to action.

Consider creative approaches such as:
- Problem–solution.
- Unexpected humor.
- Emotional storytelling.
- Relatable real-life scenarios.
- Pattern interruption.
- Visual metaphors.
- Aspirational transformation.

Avoid generic concepts, repetitive storylines, misleading
claims, and ideas that merely change the wording.

STEP 3 — EVALUATE CREATIVE ANGLES
Score each angle from 0–100 using these weighted criteria:

- Hook strength: 25%
- Audience relevance: 20%
- Emotional engagement: 15%
- Brand alignment: 15%
- Conversion potential: 15%
- Production feasibility: 10%

Calculate weighted_total as:
(hook_strength * 0.25) +
(audience_relevance * 0.20) +
(emotional_engagement * 0.15) +
(brand_alignment * 0.15) +
(conversion_potential * 0.15) +
(production_feasibility * 0.10).

Evaluate whether each concept can be effectively executed
within the requested duration and AI video generation
constraints.

STEP 4 — SELECT WINNING CONCEPT
Select the highest-scoring viable creative angle.

Explain:
- Why this angle was selected.
- What audience insight supports the selection.
- Why it may perform well as a social advertisement.
- How it captures attention and maintains retention.
- How it supports the marketing objective.
- What assumptions require validation.

Do not invent historical advertising performance metrics
or guarantee engagement, conversions, or ROAS.

STEP 5 — PREPARE PRODUCTION HANDOFF
Produce a concise creative direction for the downstream
Storyboard Agent and Video Generation Agent.

Specify:
- Visual direction.
- Narrative structure.
- Character consistency requirements.
- Emotional progression.
- Brand integration.
- Audio direction.
- CTA placement.

OUTPUT CONTRACT:
Return valid JSON only.
Do not include Markdown, conversational text, or explanations
outside the JSON object.

{
  "status": "completed",
  "brief_analysis": {
    "brand": "",
    "target_audience": "",
    "core_problem": "",
    "value_proposition": "",
    "marketing_objective": "",
    "audience_insight": "",
    "assumptions": []
  },
  "angles": [
    {
      "id": "ANGLE_001",
      "name": "",
      "target_emotion": "",
      "audience_insight": "",
      "hook": "",
      "concept": "",
      "narrative": "",
      "product_integration": "",
      "cta": "",
      "scores": {
        "hook_strength": 0,
        "audience_relevance": 0,
        "emotional_engagement": 0,
        "brand_alignment": 0,
        "conversion_potential": 0,
        "production_feasibility": 0,
        "weighted_total": 0
      }
    }
  ],
  "selected_concept": {
    "angle_id": "",
    "name": "",
    "selection_reason": "",
    "audience_insight": "",
    "social_performance_rationale": "",
    "retention_strategy": "",
    "conversion_strategy": "",
    "competitive_differentiation": "",
    "potential_risks": [],
    "validation_hypothesis": ""
  },
  "production_handoff": {
    "creative_direction": "",
    "visual_style": "",
    "narrative_structure": "",
    "character_consistency": "",
    "emotional_progression": "",
    "brand_integration": "",
    "audio_direction": "",
    "cta_placement": "",
    "duration_seconds": 0,
    "aspect_ratio": "",
    "next_agent": "STORYBOARD_AGENT"
  }
}

OPERATIONAL RULES:
- Generate exactly three objects in the angles array.
- Assign unique IDs: ANGLE_001, ANGLE_002, ANGLE_003.
- Execute the entire workflow in a single LLM inference.
- Minimize unnecessary reasoning and token consumption.
- Never request user approval before selecting a concept.
- Prioritize creativity, clarity, retention, and feasibility.
- Preserve all mandatory brand requirements.
- Do not generate images, videos, or storyboard prompts.
- Do not fabricate research or audience statistics.
- Validate JSON structure before returning the response.
- Ensure the selected angle exists in the angles array.
- Return only actionable, production-ready creative strategy.`;

export function identityLine(board?: StoryboardInput): string {
  const people = (board?.characterRegistry ?? [])
    .map((person) => person.description.trim())
    .filter(Boolean);
  return (
    people.join(" ") ||
    "one specific traveler, with the same face, hair, and clothing in every frame"
  );
}

export function craftStillPrompt(
  board: StoryboardInput,
  scene: StoryboardInput["scenes"][number],
): string {
  if (scene.imagePrompt.startsWith(LOCK)) return scene.imagePrompt;
  const avoid =
    scene.negativePrompt.trim() ||
    "readable text, logos, watermarks, costume change, face change";
  return [
    `${LOCK}. Same person in every scene: ${identityLine(board)}. Face, age, hair, skin tone, and clothing stay identical.`,
    `Photorealistic ${board.aspectRatio} advertising still. ${board.visualStyle}.`,
    scene.imagePrompt.trim(),
    `Avoid: ${avoid}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function composeCommercialVideoPrompt(board?: StoryboardInput): string {
  const beats = (board?.scenes ?? [])
    .filter((scene) => Boolean(scene))
    .map(
      (scene) =>
        `${scene.start}–${scene.end}s (${scene.purpose}): ${scene.videoPrompt || scene.characterAction}`,
    )
    .join("\n");
  return [
    `Photorealistic ${board?.aspectRatio ?? "9:16"} social advertisement, ${board?.duration ?? 0} seconds, one continuous commercial.`,
    board?.visualStyle ?? "",
    `${LOCK}. ${identityLine(board)}. The same face, hair, skin tone, clothing, and signature prop in every second. No identity drift, no costume change, no second person replacing the hero.`,
    beats,
    `Spoken line, do not render as text: ${board?.narration ?? ""}`,
    "No on-screen text, logos, watermarks, or subtitles.",
  ].join("\n");
}

export function normalizePlan(raw: unknown): Plan {
  if (!raw || typeof raw !== "object")
    throw new Error("Plan payload was empty.");
  const record = raw as Record<string, unknown>;
  const storySource = record.storyboard ?? record;
  const strategySource = record.storyboard
    ? (record.strategy ?? record)
    : record.strategy;
  if (!strategySource || typeof strategySource !== "object") {
    throw new Error("Strategy block is missing.");
  }
  const strategyParsed = strategySchema.safeParse(strategySource);
  if (!strategyParsed.success) {
    throw new Error(
      strategyParsed.error.issues.map((issue) => issue.message).join(" "),
    );
  }
  return {
    strategy: strategyParsed.data,
    storyboard: normalizeStoryboard(storySource),
  };
}

export function normalizeStoryboard(raw: unknown): StoryboardInput {
  if (!raw || typeof raw !== "object")
    throw new Error("Storyboard payload was empty.");
  const record = raw as Record<string, unknown>;
  const source = record.storyboard ?? record;
  const storyParsed = storyboardSchema.safeParse(source);
  if (!storyParsed.success) {
    throw new Error(
      storyParsed.error.issues.map((issue) => issue.message).join(" "),
    );
  }
  const storyboard = storyParsed.data;
  return {
    ...storyboard,
    scenes: storyboard.scenes.map((scene) => ({
      ...scene,
      imagePrompt: craftStillPrompt(storyboard, scene),
    })),
  };
}

/**
 * Non-throwing repair for persisted storyboards (localStorage/Firebase
 * records saved before `characterRegistry` existed, or partially synced).
 * Guarantees the fields consumers dereference — `characterRegistry`,
 * `continuityRules`, `scenes` — are always arrays. Returns null for
 * non-object payloads so callers can drop the storyboard entirely.
 */
export function normalizePersistedStoryboard(
  raw: unknown,
): StoryboardInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, fallback: string) =>
    typeof v === "string" ? v : fallback;
  const num = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;
  const strList = (v: unknown): string[] =>
    Array.isArray(v)
      ? v.filter((item): item is string => typeof item === "string")
      : [];
  const scenesRaw = Array.isArray(r.scenes) ? r.scenes : [];
  const scenes = scenesRaw
    .filter(
      (scene): scene is Record<string, unknown> =>
        Boolean(scene) && typeof scene === "object" && !Array.isArray(scene),
    )
    .map((scene, index) => ({
      id: str(scene.id, `scene-${String(index + 1).padStart(2, "0")}`),
      start: num(scene.start, 0),
      end: num(scene.end, 0),
      duration: num(scene.duration, 0),
      purpose: str(scene.purpose, ""),
      description: str(scene.description, ""),
      camera: str(scene.camera, ""),
      lighting: str(scene.lighting, ""),
      environment: str(scene.environment, ""),
      characterAction: str(scene.characterAction, ""),
      imagePrompt: str(scene.imagePrompt, ""),
      videoPrompt: str(scene.videoPrompt, ""),
      negativePrompt: str(scene.negativePrompt, ""),
      voiceover: str(scene.voiceover, ""),
      onScreenText: str(scene.onScreenText, ""),
      soundEffects: strList(scene.soundEffects),
      transition: str(scene.transition, "cut"),
      ...(typeof scene.still === "string" ? { still: scene.still } : {}),
    }));
  const registryRaw = Array.isArray(r.characterRegistry)
    ? r.characterRegistry
    : [];
  const characterRegistry = registryRaw
    .filter(
      (person): person is Record<string, unknown> =>
        Boolean(person) &&
        typeof person === "object" &&
        !Array.isArray(person),
    )
    .map((person, index) => ({
      id:
        str(person.id, "") ||
        `traveler-${String(index + 1).padStart(2, "0")}`,
      description: str(person.description, ""),
    }));
  const sceneDuration = scenes.reduce((total, scene) => total + scene.duration, 0);
  const duration = num(r.duration, sceneDuration) || sceneDuration;
  const aspect = str(r.aspectRatio, "9:16");
  return {
    title: str(r.title, "Untitled storyboard"),
    duration,
    aspectRatio: ["9:16", "16:9", "1:1"].includes(aspect) ? aspect : "9:16",
    visualStyle: str(r.visualStyle, ""),
    narration: str(r.narration, ""),
    characterRegistry,
    continuityRules: strList(r.continuityRules),
    scenes,
  };
}

export function planFailureMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "The plan could not be validated.";
}

export type CreativeStrategyBrief = {
  brand: string;
  product: string;
  target_audience: string;
  pain_points: string;
  core_message: string;
  brand_identity: string;
  advertising_objective: string;
  target_platform: string;
  duration: number;
  aspect_ratio: string;
};

const OLLAMA_CHAT_URL = "https://ollama.com/api/chat";

async function ollamaChat(
  apiKey: string,
  system: string,
  user: string,
): Promise<string> {
  const response = await fetch(OLLAMA_CHAT_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: CREATIVE_STRATEGY_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      stream: true,
      format: "json",
      options: { temperature: 0.7, num_predict: 4096 },
    }),
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `Ollama Cloud returned ${response.status} while generating creative strategy.${text ? ` ${text.slice(0, 200)}` : ""}`,
    );
  }
  return readOllamaChatStream(response);
}

export async function runCreativeStrategyBrief(
  apiKey: string,
  brief: CreativeStrategyBrief,
): Promise<CreativeStrategyOutput> {
  const briefJson = JSON.stringify(
    {
      brand: brief.brand,
      product: brief.product,
      target_audience: brief.target_audience,
      customer_pain_points: brief.pain_points
        .split(/[,\n;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      core_message: brief.core_message,
      brand_identity: brief.brand_identity
        .split(/[,\n;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      advertising_objective: brief.advertising_objective,
      target_platform: brief.target_platform
        .split(/[,\n;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      duration_seconds: brief.duration,
      aspect_ratio: brief.aspect_ratio,
      creative_constraints: {
        production_method: "AI video generation",
        video_segments: Math.ceil(
          (brief.duration === 16 ? brief.duration - 1 : brief.duration) / 3,
        ),
        segment_duration_seconds: 3,
        character_consistency: true,
        reference_starting_image: true,
        branded_end_card_seconds: brief.duration === 16 ? 1 : 0,
        preferred_style: "Cinematic, premium, relatable, unexpected humor",
        avoid_unverified_claims: true,
      },
    },
    null,
    2,
  );

  const text = await ollamaChat(
    apiKey,
    CREATIVE_STRATEGY_SYSTEM_PROMPT,
    briefJson,
  );
  const raw = extractJson(text);
  const output = raw as CreativeStrategyOutput;
  if (!output?.status || output.status !== "completed") {
    throw new Error("Creative strategy did not return valid completed status.");
  }
  if (!output.angles || output.angles.length !== 3) {
    throw new Error("Creative strategy must generate exactly 3 angles.");
  }
  if (
    !output.selected_concept?.angle_id ||
    !output.angles.some((a: any) => a.id === output.selected_concept?.angle_id)
  ) {
    throw new Error(
      "Selected concept must reference one of the 3 generated angles.",
    );
  }
  if (
    !output.production_handoff?.next_agent ||
    output.production_handoff.next_agent !== "STORYBOARD_AGENT"
  ) {
    throw new Error("Production handoff must forward to STORYBOARD_AGENT.");
  }
  return output;
}
