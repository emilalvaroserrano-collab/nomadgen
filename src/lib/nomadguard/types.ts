export type Brief = {
  brand: string;
  industry: string;
  fictionalBrand: boolean;
  audience: { ageRange: string; description: string };
  customerProblems: string[];
  coreMessage: string;
  brandFeel: string[];
  advertisingObjective: string;
  platforms: string[];
  duration: number;
  aspectRatio: "9:16" | "16:9" | "1:1";
  resolution: string;
  language: string;
  cta: string;
};

export type Angle = {
  id: string;
  name: string;
  targetEmotion: string;
  audienceInsight: string;
  hook: string;
  concept: string;
  cta: string;
  scores: {
    hookStrength: number;
    audienceRelevance: number;
    brandAlignment: number;
    visualFeasibility: number;
  };
};

export type Strategy = {
  angles: Angle[];
  selectedAngleId: string;
  selectionReason: string;
  expectedAdvertisingStrength: string;
  creativeRisks: string[];
};

export type Scene = {
  id: string;
  start: number;
  end: number;
  duration: number;
  purpose: string;
  description: string;
  camera: string;
  lighting: string;
  environment: string;
  characterAction: string;
  imagePrompt: string;
  videoPrompt: string;
  negativePrompt: string;
  voiceover: string;
  onScreenText: string;
  soundEffects: string[];
  transition: string;
  still?: string;
};

export type Storyboard = {
  title: string;
  duration: number;
  aspectRatio: string;
  visualStyle: string;
  narration: string;
  characterRegistry: { id: string; description: string }[];
  continuityRules: string[];
  scenes: Scene[];
};

export type CreativeQa = {
  realism: number;
  visualConsistency: number;
  briefAdherence: number;
  hookStrength: number;
  advertisingQuality: number;
  ctaReadability: number;
  overallScore: number;
  issues: string[];
  recommendations: string[];
  passed: boolean;
  model?: string;
  media?: string[];
  evaluationScope?: string;
  notes?: string;
};

export type TechnicalQa = {
  fileExists: boolean;
  decodable: boolean;
  fileSizeBytes?: number;
  duration: number | null;
  resolution: string | null;
  sourceResolution?: string | null;
  sourceFrameRate?: number | null;
  upscaled?: boolean;
  aspectRatio: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  frameRate?: number | null;
  pixelFormat?: string | null;
  faststart?: boolean;
  valid: boolean;
  failures?: string[];
  notes?: string;
};

export type QaReport = {
  technical: TechnicalQa;
  creative: CreativeQa | null;
  provenance?: Record<string, string | boolean>;
};

export const DEFAULT_BRIEF: Brief = {
  brand: "NomadGuard",
  industry: "Travel protection",
  fictionalBrand: true,
  audience: { ageRange: "25-40", description: "Frequent travelers" },
  customerProblems: [
    "Flight delays",
    "Flight cancellations",
    "Travel disruptions",
    "Unexpected financial loss",
    "Uncertainty and stress",
  ],
  coreMessage: "Travel with confidence.",
  brandFeel: ["Modern", "Premium", "Trustworthy", "Confident", "Photorealistic"],
  advertisingObjective: "Brand awareness",
  platforms: ["Instagram Reels", "TikTok"],
  duration: 16,
  aspectRatio: "9:16",
  resolution: "1080x1920",
  language: "English",
  cta: "Travel with confidence.",
};

export const DEMO_ID = "demo-nomadguard";

export const TEMPLATES: { id: string; label: string; prompt: string }[] = [
  {
    id: "product",
    label: "Product commercial",
    prompt:
      "Create a premium 16-second product commercial for NomadGuard. Show one traveler moving from a flight disruption to quiet confidence. Do not invent coverage amounts or guaranteed payouts.",
  },
  {
    id: "travel",
    label: "Travel advertisement",
    prompt:
      "Create a premium 16-second advertisement for NomadGuard showing how travelers can feel confident when unexpected travel disruptions occur.",
  },
  {
    id: "ugc",
    label: "UGC advertisement",
    prompt:
      "Create a 16-second vertical ad that feels like a polished creator film: a frequent traveler filming herself at the airport after a delay, then walking on with composure. Fictional brand NomadGuard. No coverage claims.",
  },
  {
    id: "cinematic",
    label: "Cinematic commercial",
    prompt:
      "Create a cinematic 16-second NomadGuard commercial. Photoreal airport light, one consistent traveler, a short moment of tension, then forward motion and the line Travel with confidence.",
  },
  {
    id: "awareness",
    label: "Brand awareness",
    prompt:
      "Create a 16-second brand awareness film for the fictional travel-protection brand NomadGuard. Audience is frequent travelers 25 to 40. Core message: Travel with confidence.",
  },
  {
    id: "demo-product",
    label: "Product demonstration",
    prompt:
      "Create a 16-second demonstration-style ad. A traveler checks a delay on her phone, steadies herself, and continues through the terminal. End on NomadGuard and Travel with confidence. No policy details.",
  },
];

export const DEFAULT_PROMPT = TEMPLATES[1].prompt;
