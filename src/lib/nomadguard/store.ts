import { create } from "zustand";
import { persist } from "zustand/middleware";
import { deleteProject, firebaseAuth, saveProject } from "@/lib/firebase";
import type { CreativeStrategy, StrategyMetrics } from "./creative-strategy";
import type {
  MediaArtifact,
  MediaLogEntry,
  MediaStage,
  MediaStoryboard,
} from "./media-storyboard";
import { migrateMediaStoryboard } from "./media-storyboard";
import type { QaReport, Storyboard, Strategy } from "./types";

export type StudioProject = {
  id: string;
  name: string;
  briefText: string;
  duration: number;
  aspectRatio: "9:16" | "16:9" | "1:1";
  strategy: Strategy | null;
  creativeStrategy?: CreativeStrategy | null;
  strategyMetrics?: StrategyMetrics | null;
  storyboard: Storyboard | null;
  mediaStoryboard?: MediaStoryboard;
  mediaArtifacts?: Partial<Record<MediaStage, MediaArtifact>>;
  mediaLogs?: MediaLogEntry[];
  mediaRunId?: string | null;
  mediaExportRetryId?: string | null;
  mediaJobIds?: string[];
  status: "planning" | "planned" | "generating" | "ready" | "failed";
  error: string | null;
  videoUrl: string | null;
  providerJobId: string | null;
  model: string | null;
  qa: QaReport | null;
  referenceUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

type StudioState = {
  projects: Record<string, StudioProject>;
  upsert: (project: StudioProject) => void;
  patch: (id: string, partial: Partial<StudioProject>) => void;
  remove: (id: string) => void;
};

function objectRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function migrateStudioState(value: unknown): StudioState {
  const persisted = objectRecord(value) ?? {};
  const projectRecords = objectRecord(persisted.projects) ?? {};
  const projects: Record<string, StudioProject> = {};
  for (const [id, value] of Object.entries(projectRecords)) {
    const source = objectRecord(value);
    if (!source || typeof source.id !== "string") continue;
    const project = { ...source } as unknown as StudioProject;
    const duration =
      typeof source.duration === "number" &&
      Number.isInteger(source.duration) &&
      source.duration >= 1 &&
      source.duration <= 60
        ? source.duration
        : 16;
    const board = migrateMediaStoryboard(source.mediaStoryboard, duration);
    if (board) project.mediaStoryboard = board;
    projects[id] = project;
  }
  return { ...persisted, projects } as unknown as StudioState;
}

export const useStudio = create<StudioState>()(
  persist(
    (set) => ({
      projects: {},
      upsert: (project) => {
        const next = { ...project, updatedAt: new Date().toISOString() };
        set((state) => ({
          projects: { ...state.projects, [project.id]: next },
        }));
        const uid = firebaseAuth()?.currentUser?.uid;
        if (uid) void saveProject(uid, next).catch(() => undefined);
      },
      patch: (id, partial) =>
        set((state) => {
          const current = state.projects[id];
          if (!current) return state;
          const next = {
            ...current,
            ...partial,
            updatedAt: new Date().toISOString(),
          };
          const uid = firebaseAuth()?.currentUser?.uid;
          if (uid) void saveProject(uid, next).catch(() => undefined);
          return { projects: { ...state.projects, [id]: next } };
        }),
      remove: (id) =>
        set((state) => {
          const next = { ...state.projects };
          delete next[id];
          const uid = firebaseAuth()?.currentUser?.uid;
          if (uid) void deleteProject(uid, id).catch(() => undefined);
          return { projects: next };
        }),
    }),
    {
      name: "nomadguard-studio",
      version: 1,
      migrate: (persistedState) => migrateStudioState(persistedState),
    },
  ),
);
