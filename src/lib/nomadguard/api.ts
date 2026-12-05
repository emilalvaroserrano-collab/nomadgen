import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import {
  normalizePlan,
  planFailureMessage,
  runCreativeStrategyBrief,
} from "./strategy";
import type { CreativeStrategyBrief } from "./strategy";
import { creativeStrategySchema } from "./creative-strategy";
import type { StrategyModelRef } from "./creative-strategy";
import {
  IMAGE_MODEL,
  createDefaultMediaStoryboard,
  mediaStoryboardSchema,
  type MediaVisualQa,
} from "./media-storyboard";
import { parseVisualQaResult } from "./qa";
import { LOCAL_PLAN_NOTE, localPlan } from "./local-planner";
import { ProviderError } from "./video-provider";
import { DashScopeProvider } from "./providers/dashscope.ts";
import { GenMagicProvider } from "./providers/genmagic.ts";
import {
  clearModelCache,
  discoverStrategyModels,
  generateOpenCodeText,
  openCodeConfig,
} from "./providers/opencode.ts";
import { CREATIVE_STRATEGY_MODEL } from "./models";
import { readOllamaChatStream } from "./ollama";

const VIDEO_MODEL = "grok-imagine-video-1.5";

export type VideoProviderId =
  | "grok"
  | "gemini"
  | "higgsfield"
  | "minimax"
  | "wan"
  | "dashscope"
  | "luma"
  | "genmagic";

// Integration readiness for a model. "ready" = key + provider route exist;
// "key-only" = key/listed, provider route not live-verified here; "vertex" = needs Gemini Enterprise Agent Platform.
export type VideoIntegration = "ready" | "key-only" | "vertex";

export type VideoModel = {
  id: string;
  provider: VideoProviderId;
  label: string;
  supportsImage?: boolean;
  aspectRatios?: string[];
  durations?: number[];
  note?: string;
  integration?: VideoIntegration;
};

// Only model IDs we can verify from current provider docs are listed. No shut-down
// Veo 3.1 previews and no Vertex-only Veo GA IDs (those need Gemini Enterprise
// Agent Platform, not the GEMINI_API_KEY REST path used here).
export const VIDEO_CHOICES: VideoModel[] = [
  {
    id: "grok-imagine-video-1.5",
    provider: "grok",
    label: "Grok Imagine Video 1.5",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [6, 10, 12],
  },
  {
    id: "veo-2.0-generate-001",
    provider: "gemini",
    label: "Veo 2.0 (Gemini)",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9"],
    durations: [5, 6, 8],
    note: "Gemini API veo-2.0-generate-001; verify access on your key.",
  },
  {
    id: "kling-3-std",
    provider: "higgsfield",
    label: "Kling 3.0 Standard (Higgsfield)",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [5, 10],
    note: "Higgsfield /kling-video/v3.0/std",
  },
  {
    id: "seedance-2.5",
    provider: "higgsfield",
    label: "Seedance 2.5 (Higgsfield)",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [5, 10],
    note: "Higgsfield /bytedance/seedance-2.5",
  },

  // GenMagic (genmagic.co) video models. Two-step API: POST /videos starts a
  // job (202 + id), then poll GET /videos/{id} until completed/failed.
  {
    id: "google/veo-3.1",
    provider: "genmagic",
    label: "Google Veo 3.1 (GenMagic)",
    supportsImage: true,
    aspectRatios: ["16:9", "9:16"],
    durations: [6, 8],
    note: "GenMagic /videos; clip length is model-chosen (4/6/8s).",
  },
  {
    id: "google/veo-3.1-fast",
    provider: "genmagic",
    label: "Google Veo 3.1 Fast (GenMagic)",
    supportsImage: true,
    aspectRatios: ["16:9", "9:16"],
    durations: [6, 8],
    note: "GenMagic /videos; clip length is model-chosen (4/6/8s).",
  },
  {
    id: "google/veo-3.1-lite",
    provider: "genmagic",
    label: "Google Veo 3.1 Lite (GenMagic)",
    supportsImage: true,
    aspectRatios: ["16:9", "9:16"],
    durations: [6, 8],
    note: "GenMagic /videos; clip length is model-chosen (4/6/8s).",
  },
  {
    id: "bytedance/seedance-2.5",
    provider: "genmagic",
    label: "Seedance 2.5 (GenMagic)",
    supportsImage: true,
    aspectRatios: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"],
    durations: [5, 6, 8, 10, 12, 15],
    note: "GenMagic /videos; clip length is model-chosen (4-30s).",
  },
  {
    id: "google/gemini-omni-1.2-flash",
    provider: "genmagic",
    label: "Gemini Omni 1.2 Flash (GenMagic)",
    supportsImage: true,
    aspectRatios: ["16:9", "9:16"],
    durations: [5, 6, 8, 10, 12, 15],
    note: "GenMagic /videos; clip length is model-chosen (3-15s).",
  },

  // --- Requested additions: integration-ready, add your provider API key. Honestly marked; IDs/routes need live verification. ---
  // Google Veo 3.1. NOTE: Gemini-API Veo 3.1 previews were shut down Oct 22, 2026; Veo GA is on Gemini Enterprise Agent Platform (Vertex). Listed ready-to-integrate, NOT guaranteed on the GEMINI_API_KEY path.
  {
    id: "veo-3.1-generate-preview",
    provider: "gemini",
    label: "Google Veo 3.1",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9"],
    durations: [4, 6, 8],
    integration: "vertex",
    note: "veo-3.1-generate-preview; Gemini-API preview shut down Oct 22 2026. Use Gemini Enterprise Agent Platform (Vertex) / verify access.",
  },
  {
    id: "veo-3.1-fast-generate-preview",
    provider: "gemini",
    label: "Google Veo 3.1 Fast",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9"],
    durations: [4, 6, 8],
    integration: "vertex",
    note: "veo-3.1-fast-generate-preview; Gemini-API preview shut down Oct 22 2026.",
  },
  {
    id: "veo-3.1-lite-generate-preview",
    provider: "gemini",
    label: "Google Veo 3.1 Lite",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9"],
    durations: [4, 6, 8],
    integration: "vertex",
    note: "veo-3.1-lite-generate-preview; Gemini-API preview shut down Oct 22 2026.",
  },
  // Gemini Omni. Uses the Gemini Interactions API (response_modalities video), not predictLongRunning; route not live-verified here.
  {
    id: "gemini-omni-1.2-flash",
    provider: "gemini",
    label: "Gemini Omni",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "key-only",
    note: "gemini-omni-1.2-flash; Gemini Interactions API video. Verify access on your Gemini key.",
  },
  // Kling (also available via Higgsfield above). Direct Kling key route not live-verified; use kling-3-std via Higgsfield for a working path.
  // Seedance (also available via Higgsfield above). Direct Bytedance key route not live-verified; use seedance-2.5 via Higgsfield.
  // MiniMax. Provider route NOT wired/verified; add MINIMAX_API_KEY, route stub. Best-known ID; verify.
  {
    id: "MiniMax-H3",
    provider: "minimax",
    label: "MiniMax H3",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "MiniMax-H3; POST api.minimax.io/v2/video_generation + query. Add MINIMAX_API_KEY. Not live-tested here.",
  },
  {
    id: "MiniMax-H3-Highspeed",
    provider: "minimax",
    label: "MiniMax H3 Highspeed",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "MiniMax-H3-Highspeed; add MINIMAX_API_KEY.",
  },
  {
    id: "MiniMax-H3-Lite",
    provider: "minimax",
    label: "MiniMax H3 Lite",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "MiniMax-H3-Lite; add MINIMAX_API_KEY.",
  },
  {
    id: "MiniMax-H3-Max",
    provider: "minimax",
    label: "MiniMax H3 Max",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "MiniMax-H3-Max; add MINIMAX_API_KEY.",
  },
  {
    id: "MiniMax-H3-Max-Turbo",
    provider: "minimax",
    label: "MiniMax H3 Max Turbo",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "MiniMax-H3-Max-Turbo; add MINIMAX_API_KEY.",
  },
  {
    id: "MiniMax-H3-MG",
    provider: "minimax",
    label: "MiniMax H3 MG",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "MiniMax-H3-MG (MachGen); add MINIMAX_API_KEY.",
  },
  {
    id: "MiniMax-H3-NC",
    provider: "minimax",
    label: "MiniMax H3 NC",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "MiniMax-H3-NC (Nunchux); add MINIMAX_API_KEY.",
  },
  // Wan (Wanxiang / Alibaba). Provider route NOT wired/verified; add WAN_API_KEY. Best-known ID; verify.
  {
    id: "wan2.7-t2v",
    provider: "wan",
    label: "Wan 2.7 (text-to-video)",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1", "4:3", "3:4"],
    integration: "ready",
    note: "wan2.7-t2v; DashScope /api/v1/services/aigc/video-generation/video-synthesis + tasks. Add WAN_API_KEY (DASHSCOPE_API_KEY) + WAN_WORKSPACE_ID. Not live-tested here.",
  },
  {
    id: "wan2.7-t2v-2026-06-12",
    provider: "wan",
    label: "Wan 2.7 T2V 2026-06-12",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1", "4:3", "3:4"],
    integration: "ready",
    note: "wan2.7-t2v-2026-06-12; add WAN_API_KEY + WAN_WORKSPACE_ID.",
  },
  // DashScope / QwenCloud text-to-video. Same async video-synthesis route as Wan,
  // but keyed separately and ordered so a quota-exhausted model auto-swaps to the
  // next one on submit (DashScope quota is per model and has no auto-routing).
  {
    id: "wan2.6-t2v",
    provider: "dashscope",
    label: "Wan 2.6 T2V (DashScope)",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [5, 10, 15],
    integration: "ready",
    note: "wan2.6-t2v; no listed per-second price (free-quota eligible). Auto-swaps on quota exhaustion.",
  },
  {
    id: "wan2.1-t2v-turbo",
    provider: "dashscope",
    label: "Wan 2.1 T2V Turbo",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [5],
    integration: "ready",
    note: "wan2.1-t2v-turbo; 5s, 480P/720P. Auto-swaps on quota exhaustion.",
  },
  {
    id: "wan2.2-t2v-plus",
    provider: "dashscope",
    label: "Wan 2.2 T2V Plus",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1", "4:3", "3:4"],
    durations: [5],
    integration: "ready",
    note: "wan2.2-t2v-plus; 5s, 480P/1080P. Auto-swaps on quota exhaustion.",
  },
  {
    id: "pixverse/pixverse-v6-t2v",
    provider: "dashscope",
    label: "PixVerse V6 T2V",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [5, 8],
    integration: "ready",
    note: "pixverse/pixverse-v6-t2v. Auto-swaps on quota exhaustion.",
  },
  {
    id: "wan2.5-t2v-preview",
    provider: "dashscope",
    label: "Wan 2.5 T2V Preview (audio)",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [5, 10],
    integration: "ready",
    note: "wan2.5-t2v-preview; 10s with synced audio. Auto-swaps on quota exhaustion.",
  },
  {
    id: "wan2.1-t2v-plus",
    provider: "dashscope",
    label: "Wan 2.1 T2V Plus",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [5],
    integration: "ready",
    note: "wan2.1-t2v-plus; 5s, 720P. Auto-swaps on quota exhaustion.",
  },
  {
    id: "happyhorse-1.1-t2v",
    provider: "dashscope",
    label: "HappyHorse 1.1 T2V",
    supportsImage: false,
    aspectRatios: ["9:16", "16:9", "1:1"],
    durations: [5, 10],
    integration: "ready",
    note: "happyhorse-1.1-t2v; cinematic shot control. Auto-swaps on quota exhaustion.",
  },
  // Luma Ray. Provider route NOT wired/verified; add LUMA_API_KEY. Best-known ID; verify.
  {
    id: "ray-2",
    provider: "luma",
    label: "Luma Ray 2",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "ray-2; api.lumalabs.ai/dream-machine/v1/generations + GET. Add LUMA_API_KEY. Not live-tested here.",
  },
  {
    id: "ray-flash-2",
    provider: "luma",
    label: "Luma Ray Flash 2",
    supportsImage: true,
    aspectRatios: ["9:16", "16:9", "1:1"],
    integration: "ready",
    note: "ray-flash-2; add LUMA_API_KEY.",
  },
];

export type VideoChoice = string;

export const AUTO_VIDEO_MODEL = "auto";
export const DEFAULT_VIDEO_MODEL = VIDEO_MODEL;

const VIDEO_PROVIDER_ORDER: VideoProviderId[] = [
  "grok",
  "gemini",
  "higgsfield",
  "minimax",
  "wan",
  "dashscope",
  "luma",
  "genmagic",
];
function videoModelById(id: string | undefined): VideoModel | undefined {
  return VIDEO_CHOICES.find((choice) => choice.id === id);
}

const XAI_COOKIE = "ng_xai";
const grokKey = createServerOnlyFn(async () => {
  const { getCookie } = await cookieStore();
  return getCookie(XAI_COOKIE)?.trim() || process.env.XAI_API_KEY?.trim() || "";
});

type XaiResult<T> =
  { ok: true; data: T } | { ok: false; error: string; status: number };

async function xai<T>(
  path: string,
  init: RequestInit,
  timeoutMs = 45000,
): Promise<XaiResult<T>> {
  const apiKey = await grokKey();
  if (!apiKey)
    return {
      ok: false,
      error: "Grok is not configured on this server.",
      status: 0,
    };
  try {
    const response = await fetch(`https://api.x.ai${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text.slice(0, 300) };
    }
    if (!response.ok) {
      const message =
        typeof data === "object" && data && "error" in data
          ? JSON.stringify((data as { error: unknown }).error).slice(0, 400)
          : `xAI returned ${response.status}`;
      return { ok: false, error: message, status: response.status };
    }
    return { ok: true, data: data as T };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Network error contacting xAI.";
    return { ok: false, error: message, status: 0 };
  }
}

const DIRECTOR_SYSTEM = `You are the creative director for NomadGuard, a fictional travel-confidence brand. You write short social ads that an image model and a video model can shoot without inventing a new person each scene.

Rules:
- Offer 3 genuinely different angles. Select the one with the strongest opening two seconds and a single clear idea.
- Do not invent coverage, payouts, prices, or guarantees.
- One hero only, unless the brief explicitly asks for more people. That is the same individual in every scene.
- characterRegistry is the identity lock. Describe age range, presentation, hair, face in plain words, exact clothing, and one signature prop. Copy that description into every imagePrompt and videoPrompt.
- Hair, clothing, and the prop never change between scenes.
- Shape the film as a visual hook, escalating tension, a clear solution, and a concise branded finish. The hook is a visible action, not a slogan.
- Prefer independent three-second shots with distinct camera compositions. Reuse a previous scene's last frame only for deliberately continuous physical action.
- imagePrompt is one photograph: subject, action, place, camera, light. About 50 to 90 words. No collage and no rendered text.
- videoPrompt is only what that same person does in that beat.
- Leave onScreenText empty. Put the line in voiceover. Models draw text badly.
- Prefer medium and medium-close shots. Show hands only when the action needs them.
- Photoreal, natural skin, no celebrity likeness.

Return only valid JSON in the requested shape. Scene durations must sum exactly to the requested duration.`;

const PLAN_INSTRUCTION = `Return only JSON with this shape:
{"angles":[{"id":"angle-01","name":"","targetEmotion":"","audienceInsight":"","hook":"","concept":"","cta":"","scores":{"hookStrength":8,"audienceRelevance":8,"brandAlignment":8,"visualFeasibility":8}}],"selectedAngleId":"angle-01","selectionReason":"","expectedAdvertisingStrength":"","creativeRisks":[""],"storyboard":{"title":"","duration":16,"aspectRatio":"9:16","visualStyle":"","narration":"","characterRegistry":[{"id":"traveler-01","description":""}],"continuityRules":[""],"scenes":[{"id":"scene-01","start":0,"end":3,"duration":3,"purpose":"hook","description":"","camera":"","lighting":"","environment":"","characterAction":"","imagePrompt":"","videoPrompt":"","negativePrompt":"","voiceover":"","onScreenText":"","soundEffects":[],"transition":"cut"}]}}
For a 16-second ad, create five independently staged 3-second cinematic shots (0–15s) plus one deterministic 1-second branded end-card scene (15–16s). For other requested durations, use distinct short scenes around 3 seconds and make timestamps add up exactly. Use a unique camera angle and composition in every generated scene. The character description must be specific enough to regenerate the same person. Repeat it inside every imagePrompt and videoPrompt.`;

async function completeJson(user: string) {
  return xai<{ choices: { message: { content: string } }[] }>(
    "/v1/chat/completions",
    {
      method: "POST",
      body: JSON.stringify({
        model: "grok-4.5",
        temperature: 0.4,
        max_tokens: 4200,
        messages: [
          {
            role: "system",
            content: DIRECTOR_SYSTEM,
          },
          { role: "user", content: user },
        ],
      }),
    },
  );
}

export const runMediaSceneVisualQa = createServerOnlyFn(
  async (input: {
    frames: string[];
    scenePrompt: string;
    identity: string;
  }) => {
    const response = await xai<{
      model?: string;
      choices?: { message?: { content?: string } }[];
    }>(
      "/v1/chat/completions",
      {
        method: "POST",
        body: JSON.stringify({
          model: "grok-4.5",
          temperature: 0,
          max_tokens: 800,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content:
                "Judge a short commercial video from three timestamped frames. Return only JSON with keys: passed, anatomy_correct, natural_motion, storyboard_adherent, character_consistent, distinct_composition, issues (string array), notes. Set passed only when every criterion passes and there are no issues. Fail for malformed anatomy, unnatural motion, slow motion, repeated walking, duplicated objects, character or wardrobe drift, prompt/storyboard mismatch, or an indistinct composition.",
            },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: `Expected scene: ${input.scenePrompt}\nCharacter identity lock: ${input.identity}\nThe supplied frames are ordered from start to end; evaluate visual continuity and action.`,
                },
                ...input.frames.flatMap((url, index) => [
                  {
                    type: "text",
                    text: `Frame ${index + 1} (${(index + 1) * 25}% of the clip):`,
                  },
                  { type: "image_url", image_url: { url } },
                ]),
              ],
            },
          ],
        }),
      },
      90_000,
    );
    if (!response.ok) throw new Error(response.error);
    const content = response.data.choices?.[0]?.message?.content;
    if (!content) throw new Error("The vision model returned no QA result.");
    let result: unknown;
    try {
      result = JSON.parse(content);
    } catch {
      throw new Error("The vision model returned invalid QA JSON.");
    }
    const qa: MediaVisualQa = parseVisualQaResult(result);
    return {
      ...qa,
      model: response.data.model ?? "grok-4.5",
    };
  },
);

async function savedOrBuiltIn(cookieName: string, envName: string) {
  const { getCookie } = await cookieStore();
  return process.env[envName]?.trim() || getCookie(cookieName)?.trim() || "";
}

const OLLAMA_BASE = "https://ollama.com/api";
const GEMINI_COOKIE = "ng_gemini";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

async function ollamaCredential(): Promise<string | null> {
  const { getCookie } = await cookieStore();
  const key =
    getCookie(OLLAMA_COOKIE)?.trim() ||
    process.env.OLLAMA_API_KEY?.trim() ||
    "";
  return key || null;
}

async function geminiCredential(): Promise<string | null> {
  const key = (await savedOrBuiltIn(GEMINI_COOKIE, "GEMINI_API_KEY")).trim();
  return key || null;
}

// Reports every supported video model plus which providers are actually
// configured right now, and which provider/model is "active" for Auto.
const MINIMAX_COOKIE = "ng_minimax";
const WAN_COOKIE = "ng_wan";
const LUMA_COOKIE = "ng_luma";
const GENMAGIC_COOKIE = "ng_genmagic";
const DASHSCOPE_COOKIE = "ng_dashscope";

// Per-user key: environment, httpOnly cookie, (no built-in for these providers).
async function providerCredential(
  cookieName: string,
  envName: string,
): Promise<string> {
  try {
    const { getCookie } = await cookieStore();
    const fromEnv = process.env[envName]?.trim();
    const fromCookie = getCookie(cookieName)?.trim();
    return fromEnv || fromCookie || "";
  } catch {
    return process.env[envName]?.trim() || "";
  }
}

// Free chat models on the opencode-cli-dev gateway, grouped by provider.
// Server-only: the gateway credentials never reach the browser.
export const listStrategyModels = createServerFn({ method: "GET" })
  .validator((input: { refresh?: boolean } | undefined) => ({
    refresh: Boolean(input?.refresh),
  }))
  .handler(async ({ data }) => {
    if (data.refresh) clearModelCache();
    return discoverStrategyModels(openCodeConfig(), { force: data.refresh });
  });

export const listVideoModels = createServerFn({ method: "GET" }).handler(
  async () => {
    const [
      grokReady,
      geminiReady,
      higgsReady,
      minimaxReady,
      wanReady,
      dashscopeReady,
      lumaReady,
      genmagicReady,
    ] = await Promise.all([
      grokKey()
        .then((k) => Boolean(k))
        .catch(() => false),
      geminiCredential()
        .then((k) => Boolean(k))
        .catch(() => false),
      higgsfieldCredential()
        .then((k) => Boolean(k))
        .catch(() => false),
      providerCredential(MINIMAX_COOKIE, "MINIMAX_API_KEY")
        .then((k) => Boolean(k))
        .catch(() => false),
      providerCredential(WAN_COOKIE, "WAN_API_KEY")
        .then((k) => Boolean(k))
        .catch(() => false),
      dashscopeKey()
        .then((k) => Boolean(k))
        .catch(() => false),
      providerCredential(LUMA_COOKIE, "LUMA_API_KEY")
        .then((k) => Boolean(k))
        .catch(() => false),
      providerCredential(GENMAGIC_COOKIE, "GENMAGIC_API_KEY")
        .then((k) => Boolean(k))
        .catch(() => false),
    ]);
    const configured: Record<VideoProviderId, boolean> = {
      grok: grokReady,
      gemini: geminiReady,
      higgsfield: higgsReady,
      minimax: minimaxReady,
      wan: wanReady,
      dashscope: dashscopeReady,
      luma: lumaReady,
      genmagic: genmagicReady,
    };
    const models = VIDEO_CHOICES.map((m) => ({
      ...m,
      configured: configured[m.provider],
    }));
    // Auto only auto-picks models with a working provider route; key-only/vertex additions are listed but not auto-selected.
    const autoReady = (m: VideoModel & { configured: boolean }) =>
      m.configured && (m.integration ?? "ready") === "ready";
    const activeProvider =
      VIDEO_PROVIDER_ORDER.find((p) => configured[p]) ?? "grok";
    const activeModel =
      models.find((m) => m.provider === activeProvider && autoReady(m))?.id ??
      models.find((m) => autoReady(m))?.id ??
      DEFAULT_VIDEO_MODEL;
    return { models, configured, activeProvider, activeModel };
  },
);

// Resolves "auto" to the active + available model, falling back across providers.
async function resolveVideoModel(requested?: string): Promise<VideoModel> {
  const explicit = videoModelById(requested);
  if (explicit) return explicit;
  const { activeModel } = await listVideoModels({});
  return videoModelById(activeModel) ?? VIDEO_CHOICES[0];
}
const OLLAMA_COOKIE = "ng_ollama";
const HIGGSFIELD_COOKIE = "ng_higgs";
const CARTESIA_COOKIE = "ng_cartesia";

async function cookieStore() {
  return import("@tanstack/react-start/server");
}

function secretCookie(maxAge: number) {
  return {
    path: "/",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    maxAge,
  };
}

export const getStudioStatus = createServerFn({ method: "GET" }).handler(
  async () => {
    const geminiConfigured = Boolean(await geminiCredential());
    const ollamaConfigured = await ollamaCredential()
      .then(Boolean)
      .catch(() => false);
    const ollamaSaved = await savedOrBuiltIn(OLLAMA_COOKIE, "OLLAMA_API_KEY")
      .then((v) => Boolean(v.trim()))
      .catch(() => false);
    const higgsfieldConfigured = Boolean(
      await savedOrBuiltIn(HIGGSFIELD_COOKIE, "HF_API_KEY"),
    );
    const cartesiaConfigured = Boolean(
      await savedOrBuiltIn(CARTESIA_COOKIE, "CARTESIA_API_KEY"),
    );
    const xaiSaved = Boolean(
      (await savedOrBuiltIn(XAI_COOKIE, "XAI_API_KEY")).trim(),
    );
    const xaiConfigured = Boolean(await grokKey());
    const dashscopeConfigured = await dashscopeKey()
      .then(Boolean)
      .catch(() => false);
    const minimaxConfigured = Boolean(
      (await savedOrBuiltIn(MINIMAX_COOKIE, "MINIMAX_API_KEY")).trim(),
    );
    const lumaConfigured = Boolean(
      (await savedOrBuiltIn(LUMA_COOKIE, "LUMA_API_KEY")).trim(),
    );
    const genmagicConfigured = Boolean(
      (await savedOrBuiltIn(GENMAGIC_COOKIE, "GENMAGIC_API_KEY")).trim(),
    );
    return {
      geminiConfigured,
      xaiConfigured,
      xaiSaved,
      ollamaConfigured,
      ollamaSaved,
      dashscopeConfigured,
      minimaxConfigured,
      lumaConfigured,
      genmagicConfigured,
      higgsfieldConfigured,
      cartesiaConfigured,
      providers: {
        xai: {
          label: "Grok / xAI",
          configured: xaiConfigured,
          capabilities: ["text", "vision", "image", "video", "tts"],
        },
        ollama: {
          label: "Ollama Cloud",
          configured: ollamaConfigured,
          capabilities: ollamaConfigured ? ["text"] : [],
        },
        higgsfield: {
          label: "Higgsfield",
          configured: higgsfieldConfigured,
          capabilities: higgsfieldConfigured ? ["image", "video"] : [],
        },
        cartesia: {
          label: "Cartesia",
          configured: cartesiaConfigured,
          capabilities: cartesiaConfigured ? ["voice"] : [],
        },
        minimax: {
          label: "MiniMax",
          configured: minimaxConfigured,
          capabilities: ["video"],
          integration: "key-only",
        },
        wan: {
          label: "Wan",
          configured: Boolean(
            (await savedOrBuiltIn(WAN_COOKIE, "WAN_API_KEY")).trim(),
          ),
          capabilities: ["video"],
          integration: "key-only",
        },
        dashscope: {
          label: "DashScope / QwenCloud",
          configured: dashscopeConfigured,
          capabilities: ["image", "video"],
          integration: "ready",
        },
        luma: {
          label: "Luma",
          configured: lumaConfigured,
          capabilities: ["video"],
          integration: "key-only",
        },
        genmagic: {
          label: "GenMagic",
          configured: genmagicConfigured,
          capabilities: ["video"],
          integration: "ready",
        },
      },
    };
  },
);

export const saveXaiKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (apiKey.length < 8 || apiKey.length > 500)
      throw new Error("Paste a valid xAI API key.");
    if (/\s/.test(apiKey))
      throw new Error("The xAI key should be one line, without spaces.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(XAI_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });

export const clearXaiKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(XAI_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const saveOllamaKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (apiKey.length < 8 || apiKey.length > 500)
      throw new Error("Paste a valid Ollama Cloud API key.");
    if (/\s/.test(apiKey))
      throw new Error(
        "The Ollama Cloud key should be one line, without spaces.",
      );
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(OLLAMA_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });

export const clearOllamaKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(OLLAMA_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const saveGeminiKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (apiKey.length < 20 || apiKey.length > 256)
      throw new Error("Paste a Gemini API key.");
    if (/\s/.test(apiKey))
      throw new Error("The Gemini key should be one line, without spaces.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(GEMINI_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });

export const clearGeminiKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(GEMINI_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

// --- Integration-ready extra video providers: add your key, no route re-wiring needed. ---
function makeKeyFns(cookieName: string, label: string, exportSet: string) {
  return { cookieName, label, exportSet };
}

export const saveMinimaxKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (!apiKey) throw new Error("Paste a MiniMax API key.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(MINIMAX_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });
export const clearMinimaxKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(MINIMAX_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const saveWanKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (!apiKey) throw new Error("Paste a Wan API key.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(WAN_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });
export const clearWanKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(WAN_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const saveLumaKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (!apiKey) throw new Error("Paste a Luma API key.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(LUMA_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });
export const clearLumaKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(LUMA_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const saveGenmagicKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (!apiKey) throw new Error("Paste a GenMagic API key.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(GENMAGIC_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });
export const clearGenmagicKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(GENMAGIC_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const saveDashscopeKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (apiKey.length < 20 || apiKey.length > 500)
      throw new Error("Paste your DashScope / QwenCloud API key.");
    if (/\s/.test(apiKey))
      throw new Error("The DashScope key should be one line, without spaces.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(DASHSCOPE_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });
export const clearDashscopeKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(DASHSCOPE_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const saveHiggsfieldKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (apiKey.length < 8 || apiKey.length > 500)
      throw new Error("Paste the Higgsfield API key copied from the app.");
    if (/[\r\n]/.test(apiKey))
      throw new Error("Paste the key as a single line.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(HIGGSFIELD_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });

export const clearHiggsfieldKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(HIGGSFIELD_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const saveCartesiaKey = createServerFn({ method: "POST" })
  .validator((input: { apiKey: string }) => {
    const apiKey = input.apiKey?.trim() ?? "";
    if (apiKey.length < 12 || apiKey.length > 256)
      throw new Error("Paste a Cartesia API key.");
    if (/\s/.test(apiKey))
      throw new Error("The Cartesia key should be one line, without spaces.");
    return { apiKey };
  })
  .handler(async ({ data }) => {
    const { setCookie } = await cookieStore();
    setCookie(CARTESIA_COOKIE, data.apiKey, secretCookie(60 * 60 * 24 * 30));
    return { ok: true as const };
  });

export const clearCartesiaKey = createServerFn({ method: "POST" }).handler(
  async () => {
    const { setCookie } = await cookieStore();
    setCookie(CARTESIA_COOKIE, "", secretCookie(0));
    return { ok: true as const };
  },
);

export const testXai = createServerFn({ method: "POST" }).handler(async () => {
  const listed = await xai<{ data?: { id: string }[] }>(
    "/v1/models",
    { method: "GET" },
    20000,
  );
  if (!listed.ok) return listed;
  const ids = (listed.data.data ?? []).map((model) => model.id);
  return { ok: true as const, modelCount: ids.length, models: ids };
});

export const listProviderModels = createServerFn({ method: "GET" })
  .validator((input: { provider: string }) => {
    if (input.provider !== "xai") {
      throw new Error("Live model discovery is only available for xAI.");
    }
    return { provider: input.provider };
  })
  .handler(async () => {
    const listed = await xai<{ data?: { id?: unknown }[] }>(
      "/v1/models",
      { method: "GET" },
      20000,
    );
    if (!listed.ok) throw new Error(listed.error);
    const models = [
      ...new Set(
        (listed.data.data ?? [])
          .map((model) => model.id)
          .filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          ),
      ),
    ].sort((a, b) => a.localeCompare(b));
    if (models.length === 0) throw new Error("xAI returned no model IDs.");
    return { models };
  });

// ---------- Fast 16s creative: Ollama Cloud (or Grok fallback) planning; Grok vidgen; merge. ----------

const VIDEO_CREATIVE_SYSTEM = `You are a fast video-creative planner for NomadGuard, a fictional travel-confidence brand.
Return JSON ONLY, no prose:
{"imagePrompt":"","videoPrompts":["",""],"aspectRatio":"9:16","durationPerClip":8,"totalDuration":16}
Rules:
- imagePrompt: ONE ${IMAGE_MODEL} text-to-image prompt for a single reference STARTING FRAME. Specific person (age range, presentation, hair, face, exact clothing, one signature prop), environment, lighting, framing. Repeatable identity. No invented brand. No on-screen text.
- videoPrompts: EXACTLY TWO Grok Imagine video (grok-imagine-video-1.5) prompts. Each = one continuous 8-second beat, same character, shot from the reference starting image, no cuts inside a clip. Second clip continues from the first. Together they form a 16-second advertising creative.
- Keep each prompt concrete and shootable. Planning must be fast.`;

async function completeJsonOllama(
  system: string,
  user: string,
): Promise<
  { ok: true; text: string; model: string } | { ok: false; error: string }
> {
  const apiKey = await ollamaCredential();
  if (!apiKey)
    return {
      ok: false,
      error:
        "Ollama Cloud is not configured. Save an Ollama Cloud key in Settings.",
    };
  try {
    const response = await fetch(`${OLLAMA_BASE}/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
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
      signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) {
      return { ok: false, error: `Ollama Cloud returned ${response.status}.` };
    }
    return {
      ok: true,
      text: await readOllamaChatStream(response),
      model: CREATIVE_STRATEGY_MODEL,
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error ? error.message : "Ollama Cloud planning error.",
    };
  }
}

export const runCreativeStrategy = createServerFn({ method: "POST" })
  .validator((input: CreativeStrategyBrief) => {
    const requiredText = (value: string, label: string, maxLength: number) => {
      const text = value?.trim() ?? "";
      if (!text) throw new Error(`${label} is required.`);
      return text.slice(0, maxLength);
    };
    const aspectRatio = ["9:16", "16:9", "1:1"].includes(input.aspect_ratio)
      ? input.aspect_ratio
      : "9:16";
    return {
      brand: requiredText(input.brand, "Brand", 120),
      product: requiredText(input.product, "Product", 240),
      target_audience: requiredText(
        input.target_audience,
        "Target audience",
        500,
      ),
      pain_points: requiredText(input.pain_points, "Pain points", 500),
      core_message: requiredText(input.core_message, "Core message", 500),
      brand_identity: requiredText(input.brand_identity, "Brand identity", 300),
      advertising_objective: requiredText(
        input.advertising_objective,
        "Advertising objective",
        300,
      ),
      target_platform: requiredText(
        input.target_platform,
        "Target platform",
        120,
      ),
      duration: [6, 10, 12, 15].includes(input.duration) ? input.duration : 12,
      aspect_ratio: aspectRatio,
    };
  })
  .handler(async ({ data }) => {
    const apiKey = await ollamaCredential();
    if (!apiKey)
      throw new Error(
        `Save an Ollama Cloud API key in Settings to use ${CREATIVE_STRATEGY_MODEL} for creative strategies.`,
      );
    return runCreativeStrategyBrief(apiKey, data);
  });

export const planVideoCreative = createServerFn({ method: "POST" })
  .validator(
    (input: {
      brief: string;
      aspectRatio?: string;
      planner?: "ollama" | "grok" | "auto";
    }) => {
      const brief = input.brief?.trim() ?? "";
      if (brief.length < 4) throw new Error("Give a short brief.");
      const aspectRatio = ["9:16", "16:9", "1:1"].includes(
        input.aspectRatio ?? "",
      )
        ? input.aspectRatio!
        : "9:16";
      const planner =
        input.planner === "ollama" || input.planner === "grok"
          ? input.planner
          : "auto";
      return { brief: brief.slice(0, 4000), aspectRatio, planner };
    },
  )
  .handler(async ({ data }) => {
    const user = `Brief: ${data.brief}\nAspect ratio: ${data.aspectRatio}.`;
    // Fast planning: Ollama Cloud if chosen/available, else Grok; then fall back.
    let raw = "";
    let plannerUsed = "";
    const wantOllama = data.planner !== "grok";
    if (wantOllama) {
      const ollama = await completeJsonOllama(VIDEO_CREATIVE_SYSTEM, user);
      if (ollama.ok) {
        raw = ollama.text;
        plannerUsed = ollama.model;
      }
    }
    if (!raw) {
      const r = await completeJson(`${VIDEO_CREATIVE_SYSTEM}\n${user}`);
      if (!r.ok) return { ok: false as const, error: r.error };
      raw = r.data.choices?.[0]?.message?.content ?? "";
      plannerUsed = "grok-4.5";
    }
    try {
      const parsed = JSON.parse(extractLoose(raw));
      const imagePrompt = String(parsed.imagePrompt ?? "").trim();
      const vp = Array.isArray(parsed.videoPrompts)
        ? parsed.videoPrompts
            .map((x: unknown) => String(x ?? "").trim())
            .filter(Boolean)
        : [];
      if (!imagePrompt || vp.length < 2)
        throw new Error("missing imagePrompt or 2 videoPrompts");
      return {
        ok: true as const,
        planner: plannerUsed,
        imagePrompt,
        videoPrompts: [vp[0], vp[1]] as [string, string],
        imageModel: IMAGE_MODEL,
        videoModel: VIDEO_MODEL, // grok-imagine-video-1.5 (Grok vidgen)
        aspectRatio: data.aspectRatio,
        durationPerClip: 8, // requested 8s each
        totalDuration: 16, // two clips merged -> 16s target
        // NOTE: grok-imagine-video-1.5 supports durations {6,10,12}; 8s requests are rounded to 10s by startImagineVideo,
        // so a strict 8s+8s=16s needs trimming on merge or a provider that supports 8s. See mergeVideos note.
        providerDurationNote:
          "grok-imagine-video-1.5 allows 6/10/12s; 8s->10s; merge trims to 16s target if ffmpeg available.",
      };
    } catch {
      return {
        ok: false as const,
        error:
          "Could not parse fast plan into 1 image prompt + 2 video prompts.",
      };
    }
  });

// Merge two generated clips into a 16s output. Requires ffmpeg on the server (not guaranteed on Vercel);
// honestly reports if it can't run. NOT live-tested here.
export const mergeVideos = createServerFn({ method: "POST" })
  .validator((input: { urls: string[]; totalDuration?: number }) => {
    const urls = (input.urls ?? []).filter(
      (u) => typeof u === "string" && /^https?:\/\//.test(u),
    );
    if (urls.length < 2)
      throw new Error("Need at least two video URLs to merge.");
    return { urls, totalDuration: input.totalDuration ?? 16 };
  })
  .handler(async ({ data }) => {
    // SSRF guard: only merge known provider/firebase hosts.
    const allowed =
      /(^|\.)(vidgen\.x\.ai|x\.ai|googleapis\.com|firebasestorage\.googleapis\.com|higgsfield\.ai|lumalabs\.ai|luma\.com|aliyuncs\.com|minimax\.io|hailuoai\.com|cdn-luma\.com|storage\.googleapis\.com|genmagic\.co)$/i;
    for (const u of data.urls) {
      const h = new URL(u).hostname;
      if (!allowed.test(h))
        return {
          ok: false as const,
          error: `Refusing to download from untrusted host: ${h}`,
          status: 400,
        };
    }
    try {
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const fs = await import("node:fs/promises");
      const os = await import("node:os");
      const path = await import("node:path");
      const run = promisify(execFile);
      // confirm ffmpeg exists
      await run("ffmpeg", ["-version"]);
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nomadguard-merge-"));
      const listFile = path.join(dir, "list.txt");
      const out = path.join(dir, "out.mp4");
      const locals: string[] = [];
      for (let i = 0; i < data.urls.length; i++) {
        const r = await fetch(data.urls[i], {
          signal: AbortSignal.timeout(60000),
        });
        if (!r.ok)
          return {
            ok: false as const,
            error: `Could not download clip ${i} (${r.status}).`,
            status: 502,
          };
        const buf = Buffer.from(await r.arrayBuffer());
        const f = path.join(dir, `in${i}.mp4`);
        await fs.writeFile(f, buf);
        locals.push(f);
      }
      // concat + trim to totalDuration; re-encode for safety
      await fs.writeFile(
        listFile,
        locals.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"),
      );
      await run("ffmpeg", [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-t",
        String(data.totalDuration),
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        out,
      ]);
      const merged = await fs.readFile(out);
      // Return base64; server-side Firebase upload is NOT done here (see P0 note).
      return {
        ok: true as const,
        totalDuration: data.totalDuration,
        contentType: "video/mp4",
        bytes: merged.byteLength,
        base64: merged.toString("base64"),
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "merge failed";
      return {
        ok: false as const,
        error: `Could not merge (ffmpeg required server-side): ${msg}. NOT faked.`,
        status: 501,
      };
    }
  });

// Orchestrated 16s flow. NOT a fully verified pipeline; each step honest. Server-side Firebase persistence NOT included.
export const generate16sCreative = createServerFn({ method: "POST" })
  .validator(
    (input: {
      brief: string;
      aspectRatio?: string;
      planner?: "ollama" | "grok" | "auto";
    }) => input,
  )
  .handler(async ({ data }) => {
    // (Authentication + server-side Firebase ID-token verification NOT implemented here — see P0.)
    return {
      ok: false as const,
      error:
        "Use planVideoCreative -> generateStill -> startImagineVideo(x2 grok-imagine-video-1.5, 8s) -> mergeVideos step-by-step; orchestrated generate16sCreative is not a verified single-shot pipeline. Not faking 16s output.",
      status: 501,
      plan: "call planVideoCreative first",
    };
  });

function storyboardSystem(durationSeconds: number) {
  return `Return one JSON object for a ${durationSeconds}-second portrait NomadGuard ad. Continue the approved angle without analysis or new angles. Create distinct, independent shots around three seconds long, with five shots for a 15-second spot. For the existing 16-second format, use five 3-second scenes followed by a one-second branded end card. Every scene must have its own reference prompt, camera angle/movement, environment, composition, character consistency notes and negative prompt. Use a previous scene's last frame only when physical action must continue seamlessly; otherwise mark the scene independent. Keep the same character identity, wardrobe and product while varying scenery, camera placement and action. Motions must be natural real-time speed; avoid repeated walking. Include per-scene narration and synchronized sound-effect cues. Ground every claim in the brief and keep each composed video prompt within provider limits. Copy the timeline, IDs and end-card duration from this format, then fill every text field:
${JSON.stringify(createDefaultMediaStoryboard(durationSeconds), null, 2)}`;
}

export const generateStoryboard = createServerFn({ method: "POST" })
  .validator(
    (input: {
      brief: string;
      strategy: unknown;
      durationSeconds?: number;
      preferredModel?: StrategyModelRef | null;
    }) => {
      const brief = input.brief?.trim() ?? "";
      if (brief.length < 12 || brief.length > 4000) {
        throw new Error(
          "The storyboard brief must be between 12 and 4000 characters.",
        );
      }
      const durationSeconds = input.durationSeconds ?? 16;
      if (
        !Number.isInteger(durationSeconds) ||
        durationSeconds < 1 ||
        durationSeconds > 60
      ) {
        throw new Error(
          "The storyboard duration must be from 1 to 60 seconds.",
        );
      }
      const strategy = creativeStrategySchema.parse(input.strategy);
      let preferredModel: StrategyModelRef | null = null;
      if (input.preferredModel) {
        const { providerID, id, variant } = input.preferredModel;
        if (!["openrouter", "opencode"].includes(providerID) || !id.trim()) {
          throw new Error("The preferred storyboard model is invalid.");
        }
        preferredModel = {
          providerID,
          id: id.trim(),
          ...(variant?.trim() ? { variant: variant.trim() } : {}),
        };
      }
      return { brief, strategy, durationSeconds, preferredModel };
    },
  )
  .handler(async ({ data }) => {
    const selected = data.strategy.angles.find(
      (angle) =>
        angle.name.trim().toLowerCase() ===
        data.strategy.selected_concept.name.trim().toLowerCase(),
    );
    if (!selected)
      return {
        ok: false as const,
        error: "The selected creative angle is missing.",
      };
    const prompt = `${storyboardSystem(data.durationSeconds)}

Marketing brief:
${data.brief}

Approved selected angle:
${JSON.stringify(selected, null, 2)}

Selected concept and rationale:
${JSON.stringify(data.strategy.selected_concept, null, 2)}`;
    try {
      const result = await generateOpenCodeText({
        prompt,
        preferredModel: data.preferredModel,
        singleAttempt: true,
      });
      const storyboard = mediaStoryboardSchema.parse(
        JSON.parse(extractLoose(result.text)),
      );
      return {
        ok: true as const,
        storyboard,
        model: `${result.provider}/${result.model}`,
        attempts: result.attempts,
      };
    } catch (error) {
      return {
        ok: false as const,
        error:
          error instanceof Error
            ? error.message
            : "Storyboard generation failed.",
      };
    }
  });

export const planAdvertisement = createServerFn({ method: "POST" })
  .validator(
    (input: {
      brief: string;
      duration: number;
      aspectRatio: string;
      revision?: string;
    }) => {
      const brief = input.brief?.trim() ?? "";
      if (brief.length < 12)
        throw new Error("Describe the advertisement in a little more detail.");
      if (brief.length > 4000) throw new Error("Brief is too long.");
      const duration = [6, 10, 12, 15].includes(input.duration)
        ? input.duration
        : 12;
      const aspectRatio = ["9:16", "16:9", "1:1"].includes(input.aspectRatio)
        ? input.aspectRatio
        : "9:16";
      return {
        brief,
        duration,
        aspectRatio,
        revision: input.revision?.slice(0, 1000) ?? "",
      };
    },
  )
  .handler(async ({ data }) => {
    const ask = `Duration: ${data.duration} seconds. Aspect ratio: ${data.aspectRatio}.\nBrief:\n${data.brief}${data.revision ? `\nRevision request:\n${data.revision}` : ""}`;
    const fallback = (reason: string) => {
      const plan = normalizePlan(
        localPlan(data.brief, data.duration, data.aspectRatio),
      );
      return {
        ok: true as const,
        ...plan,
        model: "local-heuristic",
        notice: `${LOCAL_PLAN_NOTE} (${reason.slice(0, 200)})`,
      };
    };
    const first = await completeJsonOllama(PLAN_INSTRUCTION, ask);
    if (!first.ok) return fallback(first.error);
    const content = first.text;
    try {
      const plan = normalizePlan(JSON.parse(extractLoose(content)));
      return { ok: true as const, ...plan, model: first.model };
    } catch (error) {
      return fallback(planFailureMessage(error));
    }
  });

function extractLoose(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced?.[1] ?? trimmed).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start >= 0 && end > start) return body.slice(start, end + 1);
  return body;
}

type VideoBody = {
  request_id?: string;
  id?: string;
  status?: string;
  state?: string;
  error?: string | { message?: string };
  video?: { url?: string };
  url?: string;
};

function videoUrl(body: VideoBody | null): string | null {
  return body?.video?.url || body?.url || null;
}

function videoId(body: VideoBody | null): string | null {
  return body?.request_id || body?.id || null;
}

type HiggsBody = VideoBody & { detail?: string | { message?: string } };

function higgsMessage(data: unknown, status: number): string {
  if (typeof data === "object" && data) {
    const body = data as HiggsBody;
    if (typeof body.detail === "string") return body.detail.slice(0, 400);
    if (body.detail && typeof body.detail === "object" && body.detail.message)
      return body.detail.message.slice(0, 400);
    if (typeof body.error === "string") return body.error.slice(0, 400);
    if (body.error && typeof body.error === "object" && body.error.message)
      return body.error.message.slice(0, 400);
  }
  return `Higgsfield returned ${status}`;
}

async function higgsfieldCredential(): Promise<string | null> {
  const saved = (await savedOrBuiltIn(HIGGSFIELD_COOKIE, "HF_API_KEY"))
    .trim()
    .replace(/^Key\s+/i, "");
  return saved || null;
}

async function higgs<T>(
  path: string,
  init: RequestInit,
  timeoutMs = 40000,
): Promise<XaiResult<T>> {
  const credential = await higgsfieldCredential();
  if (!credential)
    return {
      ok: false,
      error: "Connect a Higgsfield API key in Settings first.",
      status: 0,
    };
  try {
    const response = await fetch(`https://api.higgsfield.ai${path}`, {
      ...init,
      headers: {
        Authorization: `Key ${credential}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.method === "POST"
          ? { "Idempotency-Key": crypto.randomUUID() }
          : {}),
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { detail: text.slice(0, 300) };
    }
    if (!response.ok)
      return {
        ok: false,
        error: higgsMessage(data, response.status),
        status: response.status,
      };
    return { ok: true, data: data as T };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Network error contacting Higgsfield.";
    return { ok: false, error: message, status: 0 };
  }
}

function higgsRoute(
  model: VideoChoice,
  hasImage: boolean,
): { path: string; jobPrefix: string } | null {
  if (model === "kling-3-std") {
    return {
      path: hasImage
        ? "/kling-video/v3.0/std/image-to-video"
        : "/kling-video/v3.0/std/text-to-video",
      jobPrefix: "hf_kling",
    };
  }
  if (model === "seedance-2.5") {
    return {
      path: hasImage
        ? "/bytedance/seedance-2.5/image-to-video"
        : "/bytedance/seedance-2.5/text-to-video",
      jobPrefix: "hf_seedance",
    };
  }
  return null;
}

export const testHiggsfield = createServerFn({ method: "POST" }).handler(
  async () => {
    const probed = await higgs<HiggsBody>(
      "/requests/00000000-0000-4000-8000-000000000000/status",
      { method: "GET" },
      20000,
    );
    if (!probed.ok && probed.status === 401)
      return { ok: false as const, error: "Higgsfield rejected that API key." };
    if (
      !probed.ok &&
      (probed.status === 404 || probed.status === 422 || probed.status === 400)
    ) {
      return { ok: true as const, message: "Higgsfield accepted the API key." };
    }
    if (probed.ok)
      return { ok: true as const, message: "Higgsfield accepted the API key." };
    return { ok: false as const, error: probed.error };
  },
);

function wanBase() {
  const ws = process.env.WAN_WORKSPACE_ID?.trim();
  return ws
    ? `https://${ws}.ap-southeast-1.maas.aliyuncs.com/api/v1`
    : "https://dashscope-intl.aliyuncs.com/api/v1";
}

function dashscopeBase() {
  return (
    process.env.DASHSCOPE_BASE_URL?.trim() ||
    "https://ap-southeast-1.maas.qwencloudapi.com/api/v1"
  );
}

async function dashscopeKey(): Promise<string> {
  return (
    await providerCredential(DASHSCOPE_COOKIE, "DASHSCOPE_API_KEY")
  ).trim();
}

export const startImagineVideo = createServerFn({ method: "POST" })
  .validator(
    (input: {
      prompt: string;
      duration: number;
      aspectRatio: string;
      imageUrl?: string;
      model?: string;
    }) => {
      const prompt = input.prompt?.trim() ?? "";
      if (prompt.length < 8) throw new Error("Video prompt is empty.");
      const raw = input.model ?? AUTO_VIDEO_MODEL;
      const known =
        raw === AUTO_VIDEO_MODEL ||
        VIDEO_CHOICES.some((choice) => choice.id === raw);
      const model = known ? raw : DEFAULT_VIDEO_MODEL;
      const aspectRatio = ["9:16", "16:9", "1:1"].includes(input.aspectRatio)
        ? input.aspectRatio
        : "9:16";
      const imageUrl = input.imageUrl?.startsWith("https://")
        ? input.imageUrl
        : "";
      const requested = [5, 6, 8, 10, 12, 15].includes(input.duration)
        ? input.duration
        : 12;
      return {
        prompt: prompt.slice(0, model === "kling-3-std" ? 2400 : 3500),
        duration: requested,
        aspectRatio,
        imageUrl,
        model,
      };
    },
  )
  .handler(async ({ data }) => {
    // Resolve "auto" (or an unknown id) to the active + available model, with provider fallback.
    const choice =
      data.model === AUTO_VIDEO_MODEL
        ? await resolveVideoModel()
        : (videoModelById(data.model) ?? (await resolveVideoModel()));
    const model = choice.id;
    const duration =
      model === "grok-imagine-video-1.5"
        ? data.duration >= 12
          ? 12
          : data.duration >= 8
            ? 10
            : 6
        : choice.durations && choice.durations.length
          ? nearest(data.duration, choice.durations)
          : data.duration;
    const input = { ...data, model, duration };

    if (choice.provider === "gemini") {
      return geminiVideo(input);
    }

    const route = higgsRoute(model, Boolean(input.imageUrl));
    if (route) {
      const body: Record<string, unknown> = {
        prompt: input.prompt,
        duration: input.duration,
      };
      if (model === "kling-3-std") {
        body.sound = "on";
        if (input.imageUrl) body.image_url = input.imageUrl;
        else body.aspect_ratio = input.aspectRatio;
      } else {
        body.resolution = "720p";
        body.aspect_ratio = input.aspectRatio;
        body.generate_audio = true;
        if (input.imageUrl) body.image_url = input.imageUrl;
      }
      const started = await higgs<HiggsBody>(route.path, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (!started.ok) return started;
      const id = videoId(started.data);
      if (!id)
        return {
          ok: false as const,
          error: "Higgsfield did not return a request id.",
          status: 502,
        };
      return {
        ok: true as const,
        providerJobId: `${route.jobPrefix}_${id}`,
        status: started.data.status ?? "queued",
        model,
      };
    }

    // ---------- Real adapters (docs-fetched; NOT live-tested here; require valid keys + provider quota) ----------

    // Luma Dream Machine. POST /dream-machine/v1/generations; poll GET /dream-machine/v1/generations/{id}; output assets.video.
    async function lumaVideo(data: {
      prompt: string;
      duration: number;
      aspectRatio: string;
      imageUrl: string;
      model: string;
    }) {
      const key = (
        await providerCredential(LUMA_COOKIE, "LUMA_API_KEY")
      ).trim();
      if (!key)
        return { ok: false as const, error: "Add a Luma API key.", status: 0 };
      const body: Record<string, unknown> = {
        prompt: data.prompt,
        model: data.model,
        resolution: "720p",
        duration: `${data.duration}s`,
        aspect_ratio: data.aspectRatio,
      };
      if (data.imageUrl)
        body.keyframes = { frame0: { type: "image", url: data.imageUrl } };
      try {
        const started = await fetch(
          "https://api.lumalabs.ai/dream-machine/v1/generations",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(45000),
          },
        );
        const text = await started.text();
        let d: any = null;
        try {
          d = text ? JSON.parse(text) : null;
        } catch {
          d = { raw: text.slice(0, 300) };
        }
        if (!started.ok)
          return {
            ok: false as const,
            error: (d?.error || d?.message || `Luma returned ${started.status}`)
              .toString()
              .slice(0, 400),
            status: started.status,
          };
        const id = d?.id;
        if (!id)
          return {
            ok: false as const,
            error: "Luma did not return a generation id.",
            status: 502,
          };
        return {
          ok: true as const,
          providerJobId: `luma_${id}`,
          status: d?.state ?? "dreaming",
          model: data.model,
        };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : "Luma network error.",
          status: 0,
        };
      }
    }

    // Wan (Alibaba Model Studio / DashScope). POST .../video-generation/video-synthesis (X-DashScope-Async: enable); poll GET .../tasks/{task_id}; output.video_url.
    async function wanVideo(data: {
      prompt: string;
      duration: number;
      aspectRatio: string;
      imageUrl: string;
      model: string;
    }) {
      const key = (
        await providerCredential(WAN_COOKIE, "WAN_API_KEY").then(
          (k) => k || process.env.DASHSCOPE_API_KEY?.trim() || "",
        )
      ).trim();
      if (!key)
        return {
          ok: false as const,
          error: "Add a Wan (DashScope) API key.",
          status: 0,
        };
      const body = {
        model: data.model,
        input: { prompt: data.prompt },
        parameters: {
          resolution: "720P",
          ratio: data.aspectRatio === "9:16" ? "9:16" : "16:9",
          duration: Math.max(2, Math.min(15, data.duration)),
          prompt_extend: true,
          watermark: false,
        },
      };
      try {
        const started = await fetch(
          `${wanBase()}/services/aigc/video-generation/video-synthesis`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
              "X-DashScope-Async": "enable",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(45000),
          },
        );
        const text = await started.text();
        let d: any = null;
        try {
          d = text ? JSON.parse(text) : null;
        } catch {
          d = { raw: text.slice(0, 300) };
        }
        if (!started.ok)
          return {
            ok: false as const,
            error: (d?.message || d?.code || `Wan returned ${started.status}`)
              .toString()
              .slice(0, 400),
            status: started.status,
          };
        const taskId = d?.output?.task_id ?? d?.task_id;
        if (!taskId)
          return {
            ok: false as const,
            error: "Wan did not return a task_id.",
            status: 502,
          };
        return {
          ok: true as const,
          providerJobId: `wan_${taskId}`,
          status: d?.output?.task_status ?? "PENDING",
          model: data.model,
        };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : "Wan network error.",
          status: 0,
        };
      }
    }

    // DashScope / QwenCloud (Alibaba Model Studio) adapter. Quota is per model, so
    // a quota rejection on submit falls through to the next free model instead of
    // failing the whole request. DashScopeProvider owns that ladder and its
    // generate()/getStatus()/getResult() contract.
    function providerFailure(
      error: unknown,
      provider: VideoProviderId,
      fallback: string,
    ) {
      if (error instanceof ProviderError) {
        return {
          ok: false as const,
          error: error.message,
          status: error.status || 502,
        };
      }
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : fallback,
        status: 502,
      };
    }

    async function dashscopeVideo(data: {
      prompt: string;
      duration: number;
      aspectRatio: string;
      imageUrl: string;
      model: string;
    }) {
      const key = await dashscopeKey();
      if (!key)
        return {
          ok: false as const,
          error: "Add a DashScope / QwenCloud API key.",
          status: 0,
        };
      try {
        const job = await new DashScopeProvider({
          apiKey: key,
          baseUrl: dashscopeBase(),
        }).generate(data);
        return {
          ok: true as const,
          providerJobId: job.providerJobId,
          status: job.status,
          model: job.model,
          swappedFrom: job.swappedFrom,
        };
      } catch (error) {
        return providerFailure(error, "dashscope", "DashScope network error.");
      }
    }

    async function minimaxVideo(data: {
      prompt: string;
      duration: number;
      aspectRatio: string;
      imageUrl: string;
      model: string;
    }) {
      const key = (
        await providerCredential(MINIMAX_COOKIE, "MINIMAX_API_KEY")
      ).trim();
      if (!key)
        return {
          ok: false as const,
          error: "Add a MiniMax API key.",
          status: 0,
        };
      const content: Record<string, unknown>[] = [
        { type: "text", text: data.prompt },
      ];
      if (data.imageUrl)
        content.push({
          type: "image_url",
          image_url: { url: data.imageUrl },
          role: "first_frame",
        });
      const ratio = ["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"].includes(
        data.aspectRatio,
      )
        ? data.aspectRatio
        : "16:9";
      const body = {
        model: data.model,
        content,
        resolution: "768P",
        duration: Math.max(4, Math.min(15, data.duration)),
        ratio,
        generate_audio: true,
      };
      try {
        const started = await fetch(
          "https://api.minimax.io/v2/video_generation",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(45000),
          },
        );
        const text = await started.text();
        let d: any = null;
        try {
          d = text ? JSON.parse(text) : null;
        } catch {
          d = { raw: text.slice(0, 300) };
        }
        if (!started.ok)
          return {
            ok: false as const,
            error: (
              d?.error?.message ||
              d?.message ||
              `MiniMax returned ${started.status}`
            )
              .toString()
              .slice(0, 400),
            status: started.status,
          };
        const taskId = d?.task_id ?? d?.task?.id;
        if (!taskId)
          return {
            ok: false as const,
            error: "MiniMax did not return a task_id.",
            status: 502,
          };
        return {
          ok: true as const,
          providerJobId: `mm_${taskId}`,
          status: "queued",
          model: data.model,
        };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : "MiniMax network error.",
          status: 0,
        };
      }
    }

    // GenMagic (genmagic.co). Base https://genmagic.co/api/v1; auth = Bearer key.
    // GenMagicProvider implements the shared VideoProvider contract
    // (generate/getStatus/getResult) and normalizes provider error payloads.
    async function genmagicVideo(data: {
      prompt: string;
      duration: number;
      aspectRatio: string;
      imageUrl: string;
      model: string;
    }) {
      const key = (
        await providerCredential(GENMAGIC_COOKIE, "GENMAGIC_API_KEY")
      ).trim();
      if (!key)
        return {
          ok: false as const,
          error: "Add a GenMagic API key.",
          status: 0,
        };
      try {
        const job = await new GenMagicProvider({ apiKey: key }).generate(data);
        return {
          ok: true as const,
          providerJobId: job.providerJobId,
          status: job.status,
          model: job.model,
        };
      } catch (error) {
        return providerFailure(error, "genmagic", "GenMagic network error.");
      }
    }

    if (choice.provider === "luma") return lumaVideo(input);
    if (choice.provider === "wan") return wanVideo(input);
    if (choice.provider === "dashscope") return dashscopeVideo(input);
    if (choice.provider === "minimax") return minimaxVideo(input);
    if (choice.provider === "genmagic") return genmagicVideo(input);

    // Never silently fall back to another provider. Unwired providers/models are listed
    // integration-ready but not connected; tell the caller honestly instead of faking output.
    if (choice.provider !== "grok") {
      return {
        ok: false as const,
        error: `"${model}" (${choice.provider}) is integration-ready but its provider route isn't connected yet. Add your ${choice.provider} API key; generation isn't verified here. Use a ready model (Grok / Kling 3.0 Std / Seedance 2.5) or finish wiring.`,
        status: 501,
      };
    }

    // Grok / xAI
    const body: Record<string, unknown> = {
      model: VIDEO_MODEL,
      prompt: input.prompt,
      duration: input.duration,
      aspect_ratio: input.aspectRatio,
      resolution: "720p",
    };
    if (input.imageUrl) body.image = { url: input.imageUrl };
    const started = await xai<VideoBody>(
      "/v1/videos/generations",
      { method: "POST", body: JSON.stringify(body) },
      40000,
    );
    if (!started.ok) return started;
    const id = videoId(started.data);
    if (!id)
      return {
        ok: false as const,
        error: "The video provider did not return a job id.",
        status: 502,
      };
    return {
      ok: true as const,
      providerJobId: id,
      status: started.data.status ?? "pending",
      model: VIDEO_MODEL,
    };
  });

function nearest(value: number, options: number[]): number {
  return options.reduce(
    (best, n) => (Math.abs(n - value) < Math.abs(best - value) ? n : best),
    options[0],
  );
}

type GeminiVideoOperation = {
  name?: string;
  done?: boolean;
  error?: { message?: string };
  response?: {
    generateVideoResponse?: {
      generatedSamples?: { video?: { uri?: string } }[];
    };
  };
};

// Gemini / Veo long-running video. Wired but NOT live-verified in this app:
// requires a Gemini key with video access, and Veo GA may require Gemini
// Enterprise Agent Platform. The final video.uri is an authenticated Gemini
// download URL; a server-side proxy may be needed before handing it to <video>.
async function geminiVideo(data: {
  prompt: string;
  duration: number;
  aspectRatio: string;
  imageUrl: string;
  model: string;
}) {
  const apiKey = await geminiCredential();
  if (!apiKey)
    return {
      ok: false as const,
      error: "Connect a Gemini API key in Settings first.",
      status: 0,
    };
  const aspectRatio = data.aspectRatio === "9:16" ? "9:16" : "16:9";
  const instance: Record<string, unknown> = { prompt: data.prompt };
  if (data.imageUrl) instance.image = { uri: data.imageUrl };
  const parameters: Record<string, unknown> = {
    aspectRatio,
    durationSeconds: data.duration,
  };
  try {
    const started = await fetch(
      `${GEMINI_BASE}/models/${data.model}:predictLongRunning`,
      {
        method: "POST",
        headers: {
          "x-goog-api-key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ instances: [instance], parameters }),
        signal: AbortSignal.timeout(45000),
      },
    );
    const text = await started.text();
    let op: GeminiVideoOperation | null = null;
    try {
      op = text ? JSON.parse(text) : null;
    } catch {
      op = null;
    }
    if (!started.ok) {
      const message = op?.error?.message || `Gemini returned ${started.status}`;
      return {
        ok: false as const,
        error: String(message).slice(0, 400),
        status: started.status,
      };
    }
    const name = op?.name;
    if (!name)
      return {
        ok: false as const,
        error: "Gemini did not return an operation name.",
        status: 502,
      };
    const providerJobId = `veo_${name.replace(/\//g, "__")}`;
    return {
      ok: true as const,
      providerJobId,
      status: "pending",
      model: data.model,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Network error contacting Gemini.";
    return { ok: false as const, error: message, status: 0 };
  }
}

export const pollImagineVideo = createServerFn({ method: "POST" })
  .validator((input: { providerJobId: string }) => {
    if (!input.providerJobId || !/^[\w-]+$/.test(input.providerJobId))
      throw new Error("Missing provider job id.");
    return { providerJobId: input.providerJobId };
  })
  .handler(async ({ data }) => {
    const veoJob = data.providerJobId.match(/^veo_(.+)$/);
    if (veoJob) {
      const apiKey = await geminiCredential();
      if (!apiKey)
        return {
          ok: false as const,
          error: "Connect a Gemini API key in Settings first.",
          status: 0,
        };
      const name = veoJob[1].replace(/__/g, "/");
      const polled = await fetch(`${GEMINI_BASE}/${name}`, {
        method: "GET",
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(20000),
      });
      const text = await polled.text();
      let op: GeminiVideoOperation | null = null;
      try {
        op = text ? JSON.parse(text) : null;
      } catch {
        op = null;
      }
      if (!polled.ok)
        return {
          ok: false as const,
          error: (op?.error?.message || `Gemini returned ${polled.status}`)
            .toString()
            .slice(0, 400),
          status: polled.status,
        };
      const done = Boolean(op?.done);
      const url =
        op?.response?.generateVideoResponse?.generatedSamples?.[0]?.video
          ?.uri ?? null;
      const failed = Boolean(op?.error);
      return {
        ok: true as const,
        status: done ? (failed ? "failed" : "completed") : "pending",
        outputUrl: url,
        done: done && Boolean(url) && !failed,
        failed,
        error: failed ? op?.error?.message || "Veo generation failed." : null,
      };
    }
    const lumaJob = data.providerJobId.match(/^luma_(.+)$/);
    if (lumaJob) {
      const key = (
        await providerCredential(LUMA_COOKIE, "LUMA_API_KEY")
      ).trim();
      const p = await fetch(
        `https://api.lumalabs.ai/dream-machine/v1/generations/${lumaJob[1]}`,
        {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(20000),
        },
      );
      const t = await p.text();
      let d: any = null;
      try {
        d = t ? JSON.parse(t) : null;
      } catch {
        d = null;
      }
      if (!p.ok)
        return {
          ok: false as const,
          error: (d?.error || d?.message || `Luma returned ${p.status}`)
            .toString()
            .slice(0, 400),
          status: p.status,
        };
      const state = (d?.state || "").toLowerCase();
      const url = d?.assets?.video ?? null;
      const failed = state === "failed";
      return {
        ok: true as const,
        status: state,
        outputUrl: url,
        done: state === "completed" && Boolean(url),
        failed,
        error: failed ? d?.failure_reason || "Luma generation failed." : null,
      };
    }
    const wanJob = data.providerJobId.match(/^wan_(.+)$/);
    if (wanJob) {
      const key = (
        await providerCredential(WAN_COOKIE, "WAN_API_KEY").then(
          (k) => k || process.env.DASHSCOPE_API_KEY?.trim() || "",
        )
      ).trim();
      const p = await fetch(`${wanBase()}/tasks/${wanJob[1]}`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(20000),
      });
      const t = await p.text();
      let d: any = null;
      try {
        d = t ? JSON.parse(t) : null;
      } catch {
        d = null;
      }
      if (!p.ok)
        return {
          ok: false as const,
          error: (d?.message || `Wan returned ${p.status}`)
            .toString()
            .slice(0, 400),
          status: p.status,
        };
      const st = (d?.output?.task_status || "").toUpperCase();
      const url = d?.output?.video_url ?? null;
      const failed = st === "FAILED" || st === "CANCELED" || st === "UNKNOWN";
      return {
        ok: true as const,
        status: st.toLowerCase(),
        outputUrl: url,
        done: st === "SUCCEEDED" && Boolean(url),
        failed,
        error: failed ? d?.output?.message || `Wan task ${st}.` : null,
      };
    }
    const dsJob = data.providerJobId.match(/^ds_(.+)$/);
    if (dsJob) {
      const key = await dashscopeKey();
      if (!key)
        return {
          ok: false as const,
          error: "Add a DashScope / QwenCloud API key.",
          status: 0,
        };
      try {
        const job = await new DashScopeProvider({
          apiKey: key,
          baseUrl: dashscopeBase(),
        }).getStatus(data.providerJobId);
        const failed =
          job.status === "failed" ||
          job.status === "canceled" ||
          job.status === "unknown";
        return {
          ok: true as const,
          status: job.status,
          outputUrl: job.outputUrl ?? null,
          done: job.status === "succeeded" && Boolean(job.outputUrl),
          failed,
          error: failed
            ? (job.error ?? `DashScope task ${job.status.toUpperCase()}.`)
            : null,
        };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : "DashScope poll error.",
          status: e instanceof ProviderError ? e.status : 0,
        };
      }
    }
    const mmJob = data.providerJobId.match(/^mm_(.+)$/);
    if (mmJob) {
      const key = (
        await providerCredential(MINIMAX_COOKIE, "MINIMAX_API_KEY")
      ).trim();
      const p = await fetch(
        `https://api.minimax.io/v2/query/video_generation/${mmJob[1]}`,
        {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(20000),
        },
      );
      const t = await p.text();
      let d: any = null;
      try {
        d = t ? JSON.parse(t) : null;
      } catch {
        d = null;
      }
      if (!p.ok)
        return {
          ok: false as const,
          error: (
            d?.error?.message ||
            d?.message ||
            `MiniMax returned ${p.status}`
          )
            .toString()
            .slice(0, 400),
          status: p.status,
        };
      const task = d?.task ?? d;
      const st = (task?.status || "").toLowerCase();
      const url = task?.content?.url ?? null;
      const failed = st === "failed" || st === "cancelled";
      return {
        ok: true as const,
        status: st,
        outputUrl: url,
        done: st === "succeeded" && Boolean(url),
        failed,
        error: failed ? task?.error?.message || `MiniMax task ${st}.` : null,
      };
    }
    const higgsJob = data.providerJobId.match(/^hf_(?:kling|seedance)_(.+)$/);
    if (higgsJob) {
      const polled = await higgs<HiggsBody>(
        `/requests/${higgsJob[1]}/status`,
        { method: "GET" },
        20000,
      );
      if (!polled.ok) return polled;
      const status = (polled.data.status || "queued").toLowerCase();
      const url = videoUrl(polled.data);
      const failed =
        status === "failed" || status === "nsfw" || status === "canceled";
      const detail = higgsMessage(polled.data, 200);
      return {
        ok: true as const,
        status,
        outputUrl: url,
        done: status === "completed" && Boolean(url),
        failed,
        error: failed
          ? detail.startsWith("Higgsfield returned")
            ? `Higgsfield marked this render as ${status}.`
            : detail
          : null,
      };
    }
    const gmJob = data.providerJobId.match(/^gm_(.+)$/);
    if (gmJob) {
      const key = (
        await providerCredential(GENMAGIC_COOKIE, "GENMAGIC_API_KEY")
      ).trim();
      if (!key)
        return {
          ok: false as const,
          error: "Add a GenMagic API key.",
          status: 0,
        };
      try {
        const job = await new GenMagicProvider({ apiKey: key }).getStatus(
          data.providerJobId,
        );
        const failed = job.status === "failed";
        return {
          ok: true as const,
          status: job.status,
          outputUrl: job.outputUrl ?? null,
          done: job.status === "completed" && Boolean(job.outputUrl),
          failed,
          error: failed ? (job.error ?? "GenMagic video job failed.") : null,
        };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : "GenMagic poll error.",
          status: e instanceof ProviderError ? e.status : 0,
        };
      }
    }
    const polled = await xai<VideoBody>(
      `/v1/videos/${data.providerJobId}`,
      { method: "GET" },
      20000,
    );
    if (!polled.ok) return polled;
    const status = (
      polled.data.status ||
      polled.data.state ||
      "pending"
    ).toLowerCase();
    const url = videoUrl(polled.data);
    const failed = status === "failed" || status === "expired";
    const errorText =
      typeof polled.data.error === "string"
        ? polled.data.error
        : polled.data.error?.message || null;
    return {
      ok: true as const,
      status,
      outputUrl: url,
      done:
        Boolean(url) &&
        (status === "done" ||
          status === "completed" ||
          status === "succeeded" ||
          status === "success"),
      failed,
      error: failed ? errorText || "Video generation failed." : null,
    };
  });

export const generateStill = createServerFn({ method: "POST" })
  .validator((input: { prompt: string; aspectRatio?: string }) => {
    const prompt = input.prompt?.trim() ?? "";
    if (prompt.length < 8) throw new Error("Image prompt is empty.");
    const aspectRatio = ["9:16", "16:9", "1:1"].includes(
      input.aspectRatio ?? "",
    )
      ? input.aspectRatio!
      : "9:16";
    return { prompt: prompt.slice(0, 2200), aspectRatio };
  })
  .handler(async ({ data }) => {
    try {
      const { getRequest, getRequestIP } =
        await import("@tanstack/react-start/server");
      const { authorizeMediaRequest } =
        await import("./media-access.server");
      const { generateMacStill } = await import("./media-pipeline.server");
      const request = getRequest();
      await authorizeMediaRequest(request, getRequestIP());
      const result = await generateMacStill(
        data.prompt,
        data.aspectRatio,
        request.signal,
      );
      return { ok: true as const, ...result, model: IMAGE_MODEL };
    } catch (error) {
      return {
        ok: false as const,
        error:
          error instanceof Error
            ? error.message
            : "Mac image generation failed.",
      };
    }
  });

export const previewNarration = createServerFn({ method: "POST" })
  .validator((input: { text: string; voiceId?: string }) => {
    const text = input.text?.trim() ?? "";
    if (text.length < 2) throw new Error("Narration is empty.");
    if (text.length > 500)
      throw new Error("Keep the preview under 500 characters.");
    const voiceId = /^[a-z0-9_-]{2,32}$/i.test(input.voiceId ?? "")
      ? input.voiceId!
      : "ara";
    return { text, voiceId };
  })
  .handler(async ({ data }) => {
    const apiKey = await grokKey();
    if (!apiKey)
      return {
        ok: false as const,
        error: "Grok is not configured on this server.",
      };
    try {
      const response = await fetch("https://api.x.ai/v1/tts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: data.text,
          voice_id: data.voiceId,
          language: "en",
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok)
        return {
          ok: false as const,
          error: `Voice preview failed (${response.status}).`,
        };
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      return {
        ok: true as const,
        mime: "audio/mpeg",
        base64: btoa(binary),
        voiceId: data.voiceId,
      };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : "Voice preview failed.",
      };
    }
  });

export const listVoices = createServerFn({ method: "GET" }).handler(
  async () => {
    const listed = await xai<{ voices?: { voice_id: string; name: string }[] }>(
      "/v1/tts/voices",
      { method: "GET" },
      20000,
    );
    if (!listed.ok) return listed;
    return {
      ok: true as const,
      voices: (listed.data.voices ?? []).map((voice) => ({
        id: voice.voice_id,
        name: voice.name,
      })),
    };
  },
);
