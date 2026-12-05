import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  VIDEO_MODEL,
  H3_VIDEO_MODEL,
  createDefaultMediaStoryboard,
  mediaStoryboardSchema,
  turboImageApiModel,
  nextIncompleteMediaStage,
  type CharacterCharacter,
  type MediaInfo,
  type MediaRun,
  type MediaStage,
  type MediaStoryboard,
} from "@/lib/nomadguard/media-storyboard";
import { useStudio } from "@/lib/nomadguard/store";
import { ProcessRecovery } from "@/components/process-recovery";

const stageLabel = (stage: MediaStage) =>
  stage === "image"
    ? "Reference image"
    : stage === "final"
      ? "Final video"
      : stage.startsWith("reference_")
        ? `Reference ${stage.slice("reference_".length)}`
        : stage.replaceAll("_", " ");

const buttonClass =
  "rounded-full bg-navy px-4 py-2 text-sm text-on-navy disabled:opacity-50";
const secondaryClass =
  "rounded-full border border-line px-4 py-2 text-sm disabled:opacity-50";
const fieldClass =
  "mt-1 w-full rounded-card border border-line bg-paper p-2.5 text-sm";

async function mediaJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/media/${path}`, {
    ...init,
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      result.error ?? `Media request returned HTTP ${response.status}.`,
    );
  return result;
}

function appearanceSummary(char: CharacterCharacter): string {
  const parts = [
    char.appearance.gender,
    char.appearance.ageGroup,
    char.appearance.hair.type &&
      (char.appearance.hair.style
        ? `${char.appearance.hair.type} hair, ${char.appearance.hair.style}`
        : `${char.appearance.hair.type} hair`),
    char.appearance.features.eyes && `${char.appearance.features.eyes} eyes`,
    char.appearance.features.skinTone &&
      `${char.appearance.features.skinTone} skin`,
    char.appearance.clothing.items.join(", "),
    char.appearance.clothing.style,
  ].filter(Boolean);
  return parts.join(" · ");
}

type Props = {
  projectId: string;
  selectedConcept: string;
  onRequestStoryboard?: () => void;
};

export function MediaStoryboardPanel({
  projectId,
  selectedConcept,
  onRequestStoryboard,
}: Props) {
  const project = useStudio((state) => state.projects[projectId]);
  const patch = useStudio((state) => state.patch);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<MediaRun | null>(null);
  const [stoppedStage, setStoppedStage] = useState<MediaStage | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const startLock = useRef(false);
  const infoRef = useRef<MediaInfo | null>(null);
  const [autoEnabled, setAutoEnabled] = useState(true);
  const autoEnabledRef = useRef(true);
  const [autoRunning, setAutoRunning] = useState(false);
  const autoRef = useRef(false);
  const autoAttemptsRef = useRef(new Map<string, number>());
  const autoStartedAtRef = useRef<number | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const lastManualScrollRef = useRef(0);
  const runCardRef = useRef<HTMLDivElement | null>(null);
  const autoLoopRef = useRef<() => Promise<void>>(async () => {});
  const board = project?.mediaStoryboard;
  const runId = project?.mediaRunId;

  useEffect(() => {
    let stopped = false;
    let refreshing = false;
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      try {
        const next = await mediaJson<MediaInfo>("info", {
          signal: AbortSignal.timeout(10_000),
        });
        if (stopped) return;
        infoRef.current = next;
        setInfo(next);
        setInfoError(null);
      } catch (cause) {
        if (stopped) return;
        infoRef.current = null;
        setInfo(null);
        setInfoError(
          cause instanceof Error
            ? cause.message
            : "Mac resources are unavailable.",
        );
      } finally {
        refreshing = false;
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!runId) return;
    const id = runId;
    const events = new EventSource(`/api/media/runs/${id}/events`);
    let stopped = false;
    let poller: number | undefined;

    function receive(next: MediaRun) {
      if (stopped) return;
      setRun(next);
      const current = useStudio.getState().projects[projectId];
      if (!current || current.mediaRunId !== id) return;
      const jobIds = [
        ...new Set([...(current.mediaJobIds ?? []), ...next.jobIds]),
      ];
      if (next.status === "running" || next.status === "cancelling") {
        if (
          jobIds.length !== (current.mediaJobIds?.length ?? 0) ||
          next.logs.length !== (current.mediaLogs?.length ?? 0)
        )
          patch(projectId, { mediaJobIds: jobIds, mediaLogs: next.logs });
        return;
      }
      const artifacts = { ...current.mediaArtifacts };
      const generatedVisual = Object.keys(next.artifacts).some(
        (stage) =>
          stage === "image" ||
          stage === "final" ||
          stage.startsWith("scene_") ||
          stage.startsWith("reference_scene_"),
      );
      if (next.artifacts.image) {
        for (const stage of Object.keys(artifacts)) {
          if (
            stage.startsWith("scene_") ||
            stage.startsWith("reference_scene_")
          )
            delete artifacts[stage as MediaStage];
        }
        delete artifacts.final;
      } else {
        for (const stage of Object.keys(next.artifacts)) {
          if (stage.startsWith("reference_scene_")) {
            delete artifacts[stage.slice("reference_".length) as MediaStage];
            delete artifacts.final;
          } else if (stage.startsWith("scene_")) {
            delete artifacts.final;
          }
        }
      }
      Object.assign(artifacts, next.artifacts);
      if (next.status === "failed") setStoppedStage(next.stage);
      else setStoppedStage(null);
      const final = artifacts.final;
      const videoUrl =
        final?.url ?? (generatedVisual ? null : current.videoUrl);
      patch(projectId, {
        mediaArtifacts: artifacts,
        mediaLogs: next.logs,
        mediaJobIds: jobIds,
        mediaRunId: null,
        mediaExportRetryId:
          next.status === "failed" &&
          next.stage === "final" &&
          current.mediaStoryboard?.scenes.every(
            (scene) => artifacts[scene.id as MediaStage],
          )
            ? next.id
            : null,
        videoUrl,
        providerJobId:
          final?.jobId ?? (generatedVisual ? null : current.providerJobId),
        qa: generatedVisual ? null : current.qa,
        status:
          next.status === "failed" ? "failed" : videoUrl ? "ready" : "planned",
        error: next.error,
      });
    }

    events.onmessage = (event) => receive(JSON.parse(event.data) as MediaRun);
    events.onerror = () => {
      if (stopped || poller !== undefined) return;
      async function poll() {
        try {
          const result = await fetch(`/api/media/runs/${id}`, {
            cache: "no-store",
            signal: AbortSignal.timeout(10_000),
          });
          if (stopped) return;
          const next = await result.json();
          if (result.ok) receive(next as MediaRun);
          else if (result.status === 404) {
            patch(projectId, {
              mediaRunId: null,
              status: "failed",
              error: "The app server lost the render session. Completed Mac outputs and job IDs remain on the Mac.",
            });
          }
        } catch {
          // EventSource reconnects automatically; the next poll will also retry.
        }
      }
      poller = window.setInterval(() => void poll(), 4000);
      void poll();
    };
    return () => {
      stopped = true;
      events.close();
      window.clearInterval(poller);
    };
  }, [projectId, patch, runId]);

  const artifacts = {
    ...project?.mediaArtifacts,
    ...(runId ? run?.artifacts : {}),
  };
  const busy = Boolean(runId || starting);
  const imageAvailable = Boolean(info && turboImageApiModel(info.models));
  const ltxAvailable = info?.models.some(
    (model) =>
      model.type === "video" && model.id === VIDEO_MODEL && model.available,
  );
  const h3Available = info?.phosphene?.available === true;
  const selectedModels = new Set(
    board?.scenes.map((scene) => scene.model) ?? [],
  );
  const videoAvailable =
    (!selectedModels.has(H3_VIDEO_MODEL) || h3Available) &&
    (!selectedModels.has(VIDEO_MODEL) || Boolean(ltxAvailable));
  const phospheneBusy = Boolean(
    info?.phosphene?.gpu_busy || (info?.phosphene?.queue_len ?? 0) > 0,
  );
  const mediaReady =
    info?.health.status === "ok" &&
    info.resources.gpu_max_concurrent_jobs === 1 &&
    !info.resources.gpu_busy &&
    info.resources.queue_len === 0 &&
    !phospheneBusy;
  const videoReady =
    mediaReady &&
    videoAvailable &&
    (!selectedModels.has(VIDEO_MODEL) || info.preset !== "disabled");

  // Board characters: every distinct character in any scene's registry,
  // with the scenes they appear in.
  const boardCharacters: { char: CharacterCharacter; scenes: string[] }[] = [];
  if (board) {
    const byId = new Map<string, { char: CharacterCharacter; scenes: string[] }>();
    board.scenes.forEach((scene, index) => {
      for (const char of scene?.characterRegistry ?? []) {
        const entry = byId.get(char.id) ?? { char, scenes: [] };
        entry.scenes.push(`Scene ${index + 1}`);
        byId.set(char.id, entry);
      }
    });
    boardCharacters.push(...byId.values());
  }

  function saveBoard(next: MediaStoryboard) {
    const current = useStudio.getState().projects[projectId];
    if (!current) return;
    const mediaArtifacts = { ...current.mediaArtifacts };
    delete mediaArtifacts.final;
    const previous = current.mediaStoryboard;
    const timelineChanged =
      !previous ||
      previous.duration_seconds !== next.duration_seconds ||
      previous.scenes.length !== next.scenes.length ||
      next.scenes.some((scene, index) => {
        const old = previous.scenes[index];
        return (
          !old ||
          old.id !== scene.id ||
          old.start !== scene.start ||
          old.end !== scene.end ||
          old.duration_seconds !== scene.duration_seconds
        );
      });
    if (timelineChanged) {
      for (const stage of Object.keys(mediaArtifacts)) {
        if (
          stage === "image" ||
          stage.startsWith("scene_") ||
          stage.startsWith("reference_scene_")
        ) {
          delete mediaArtifacts[stage as MediaStage];
        }
      }
    }
    patch(projectId, {
      mediaStoryboard: next,
      mediaArtifacts,
      mediaExportRetryId: null,
    });
  }

  function updateScene(
    sceneId: string,
    update: Partial<MediaStoryboard["scenes"][number]>,
  ) {
    if (!board) return;
    saveBoard({
      ...board,
      scenes: board.scenes.map((scene) =>
        scene.id === sceneId ? { ...scene, ...update } : scene,
      ),
    });
    const current = useStudio.getState().projects[projectId];
    if (!current) return;
    const mediaArtifacts = { ...current.mediaArtifacts };
    const start = board.scenes.findIndex((scene) => scene.id === sceneId);
    for (let index = start; index < board.scenes.length; index++) {
      const affected = board.scenes[index]!;
      if (index > start && affected.reference_mode === "independent") break;
      delete mediaArtifacts[affected.id as MediaStage];
      delete mediaArtifacts[`reference_${affected.id}` as MediaStage];
    }
    delete mediaArtifacts.final;
    patch(projectId, { mediaArtifacts, mediaExportRetryId: null });
  }

  function nextCharacterId(): string {
    const used = new Set(boardCharacters.map((entry) => entry.char.id));
    let n = boardCharacters.length + 1;
    while (used.has(`char_${String(n).padStart(2, "0")}`)) n++;
    return `char_${String(n).padStart(2, "0")}`;
  }

  function addSceneCharacter(sceneId: string) {
    const scene = board?.scenes.find((item) => item.id === sceneId);
    if (!scene) return;
    const blank: CharacterCharacter = {
      id: nextCharacterId(),
      // Schema content fields require min(1); start from valid defaults the
      // user then edits (blank strings would fail board validation on generate).
      name: "New character",
      description: "Describe this character",
      ageRange: "Unspecified",
      demographics: [],
      appearance: {
        hair: { type: "", style: "" },
        features: { eyes: "", skinTone: "" },
        clothing: { items: [] },
      },
      signatureProps: [],
      backgroundContext: "",
    };
    updateScene(sceneId, {
      characterRegistry: [...(scene.characterRegistry ?? []), blank],
    });
  }

  function updateSceneCharacter(
    sceneId: string,
    charId: string,
    update: Partial<CharacterCharacter>,
  ) {
    const scene = board?.scenes.find((item) => item.id === sceneId);
    if (!scene) return;
    updateScene(sceneId, {
      characterRegistry: (scene.characterRegistry ?? []).map((char) =>
        char.id === charId ? { ...char, ...update } : char,
      ),
    });
  }

  function removeSceneCharacter(sceneId: string, charId: string) {
    const scene = board?.scenes.find((item) => item.id === sceneId);
    if (!scene) return;
    updateScene(sceneId, {
      characterRegistry: (scene.characterRegistry ?? []).filter(
        (char) => char.id !== charId,
      ),
    });
  }

  function approveScene(sceneId: string) {
    const current = useStudio.getState().projects[projectId];
    const artifact = current?.mediaArtifacts?.[sceneId as MediaStage];
    if (!current || !artifact?.qa) return;
    patch(projectId, {
      mediaArtifacts: {
        ...current.mediaArtifacts,
        [sceneId]: {
          ...artifact,
          qa: {
            ...artifact.qa,
            passed: true,
            visual: {
              passed: true,
              model: "human-review",
              issues: [],
              notes: "Scene visually reviewed and approved.",
            },
          },
        },
      },
    });
  }

  async function generate(stage: MediaStage) {
    if (!board || busy || startLock.current) return;
    const valid = mediaStoryboardSchema.safeParse(board);
    if (!valid.success) {
      setStoppedStage(stage);
      setError(
        valid.error.issues
          .map(
            (issue) =>
              `${issue.path.join(".") || "Storyboard"} ${issue.message}`,
          )
          .join(" · "),
      );
      return;
    }
    startLock.current = true;
    setStoppedStage(null);
    setError(null);
    setRun(null);
    setStarting(true);
    try {
      const scene = board.scenes.find((item) => item.id === stage);
      const sceneIndex = scene
        ? board.scenes.findIndex((item) => item.id === scene.id)
        : -1;
      const previousScene =
        sceneIndex > 0
          ? artifacts[board.scenes[sceneIndex - 1]!.id as MediaStage]
          : undefined;
      const reference = scene
        ? scene.reference_mode === "previous_scene_last_frame"
          ? previousScene
          : (artifacts[`reference_${scene.id}` as MediaStage] ??
            (sceneIndex === 0 ? artifacts.image : undefined))
        : undefined;
      const approvedScenes =
        stage === "final"
          ? Object.fromEntries(
              board.scenes.map((item) => {
                const artifact = artifacts[item.id as MediaStage];
                return [
                  item.id,
                  {
                    jobId: artifact?.jobId,
                    url: artifact?.url,
                    qa: { passed: artifact?.qa?.passed === true },
                  },
                ];
              }),
            )
          : undefined;
      const next = await mediaJson<MediaRun>("runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          stage,
          storyboard: valid.data,
          ...(approvedScenes ? { approvedScenes } : {}),
          ...(reference
            ? { reference: { jobId: reference.jobId, url: reference.url } }
            : {}),
        }),
      });
      setRun(next);
      patch(projectId, {
        mediaRunId: next.id,
        status: "generating",
        error: null,
      });
    } catch (cause) {
      setStoppedStage(stage);
      setError(
        cause instanceof Error
          ? cause.message
          : "The Mac render could not start.",
      );
    } finally {
      startLock.current = false;
      setStarting(false);
    }
  }

  async function retryExport() {
    const retryId = project?.mediaExportRetryId;
    if (!retryId || busy || startLock.current) return;
    startLock.current = true;
    setStarting(true);
    setError(null);
    try {
      const next = await mediaJson<MediaRun>(`runs/${retryId}/retry-export`, {
        method: "POST",
      });
      setRun(next);
      patch(projectId, {
        mediaRunId: next.id,
        status: "generating",
        error: null,
      });
    } catch (cause) {
      setStoppedStage("final");
      setError(
        cause instanceof Error
          ? cause.message
          : "The export could not be retried.",
      );
    } finally {
      startLock.current = false;
      setStarting(false);
    }
  }

  async function cancel() {
    if (!runId || cancelling) return;
    autoEnabledRef.current = false;
    setAutoEnabled(false);
    setCancelling(true);
    setError(null);
    try {
      setRun(
        await mediaJson<MediaRun>(`runs/${runId}/cancel`, { method: "POST" }),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The cancel request could not be sent.",
      );
    } finally {
      setCancelling(false);
    }
  }

  function continueProcess() {
    if (!board) {
      onRequestStoryboard?.();
      return;
    }
    if (project?.mediaExportRetryId) {
      void retryExport();
      return;
    }
    const stage = nextIncompleteMediaStage(board, artifacts);
    if (!stage) {
      setError(
        "Every scene is generated but still needs its visual review to pass before the final export can continue.",
      );
      return;
    }
    void generate(stage);
  }

  function restartProcess() {
    if (!board) {
      patch(projectId, { status: "planned", error: null });
      onRequestStoryboard?.();
      return;
    }
    patch(projectId, {
      mediaArtifacts: {},
      mediaRunId: null,
      mediaExportRetryId: null,
      mediaJobIds: [],
      mediaLogs: [],
      videoUrl: null,
      providerJobId: null,
      qa: null,
      status: "planned",
      error: null,
    });
    setRun(null);
    setStoppedStage(null);
    setError(null);
    void generate("image");
  }

  function formatElapsed(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  async function waitForRunTerminal(id: string): Promise<MediaRun | null> {
    for (let attempt = 0; attempt < 1200; attempt++) {
      if (!autoEnabledRef.current && autoRef.current) return null;
      try {
        const runNow = await mediaJson<MediaRun>(`runs/${id}`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (
          runNow.status === "complete" ||
          runNow.status === "failed" ||
          runNow.status === "cancelled"
        )
          return runNow;
      } catch {
        // Transient poll failure: the SSE/poll pipeline in this panel keeps
        // the store updated; keep waiting for the terminal state.
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    return null;
  }

  async function runStageAndWait(stage: MediaStage): Promise<boolean> {
    await generate(stage);
    const id = useStudio.getState().projects[projectId]?.mediaRunId;
    if (!id) return false;
    const finished = await waitForRunTerminal(id);
    return finished?.status === "complete";
  }

  async function waitUntilMacReady(): Promise<boolean> {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (!autoEnabledRef.current) return false;
      const current = infoRef.current;
      if (
        current?.health.status === "ok" &&
        !current.resources.gpu_busy &&
        current.resources.queue_len === 0 &&
        !current.phosphene?.gpu_busy
      )
        return true;
      await new Promise((resolve) => setTimeout(resolve, 4000));
    }
    return false;
  }

  // P1 autonomous production: run image → per-scene references/scenes →
  // final export back-to-back, preserving every QA-passed clip. Stops on
  // the first failure (recovery bar offers Continue/Restart) or when a
  // scene is held for human review. Manual controls remain available.
  async function autonomousLoop() {
    if (autoRef.current) return;
    autoRef.current = true;
    setAutoRunning(true);
    autoStartedAtRef.current = Date.now();
    try {
      for (;;) {
        if (!autoEnabledRef.current) break;
        const current = useStudio.getState().projects[projectId];
        const currentBoard = current?.mediaStoryboard;
        if (!current || !currentBoard) break;
        const currentArtifacts = current.mediaArtifacts ?? {};
        if (currentArtifacts.final) break;
        const stage = nextIncompleteMediaStage(
          currentBoard,
          currentArtifacts,
          current.mediaExportRetryId,
        );
        if (!stage) break;
        const attempts = (autoAttemptsRef.current.get(stage) ?? 0) + 1;
        autoAttemptsRef.current.set(stage, attempts);
        if (attempts > 3) {
          setError(
            `Auto-production stopped: ${stageLabel(stage)} did not pass after repeated attempts. Review the clip or use Restart Process.`,
          );
          break;
        }
        if (!(await waitUntilMacReady())) break;
        const ok =
          stage === "final" && current.mediaExportRetryId
            ? await (async () => {
                await retryExport();
                const id =
                  useStudio.getState().projects[projectId]?.mediaRunId;
                if (!id) return false;
                const finished = await waitForRunTerminal(id);
                return finished?.status === "complete";
              })()
            : await runStageAndWait(stage);
        if (!ok) break;
      }
    } finally {
      autoRef.current = false;
      setAutoRunning(false);
    }
  }
  autoLoopRef.current = autonomousLoop;

  // Manual scrolling pauses auto-scroll for a while (P4): remember the last
  // wheel/touch scroll so the Jump button stays the user's way back.
  useEffect(() => {
    const mark = () => {
      lastManualScrollRef.current = Date.now();
    };
    window.addEventListener("wheel", mark, { passive: true });
    window.addEventListener("touchmove", mark, { passive: true });
    return () => {
      window.removeEventListener("wheel", mark);
      window.removeEventListener("touchmove", mark);
    };
  }, []);

  useEffect(() => {
    if (!runId) return;
    if (Date.now() - lastManualScrollRef.current < 8000) return;
    runCardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [runId]);

  useEffect(() => {
    if (!autoRunning && !runId) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [autoRunning, runId]);

  useEffect(() => {
    if (
      board &&
      autoEnabled &&
      !busy &&
      project?.status === "planned" &&
      !project.mediaArtifacts?.final
    ) {
      void autoLoopRef.current();
    }
    // Re-evaluate when production-relevant state changes; the loop itself
    // re-reads fresh store state each iteration and is single-flight.
  }, [
    board,
    autoEnabled,
    busy,
    project?.status,
    project?.mediaArtifacts,
    info,
  ]);

  function jumpToCurrentActivity() {
    runCardRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }

  return (
    <section
      aria-labelledby="media-storyboard-title"
      className="space-y-4 rounded-card border border-line bg-paper p-4 sm:p-5"
    >
      <div>
        <h2
          id="media-storyboard-title"
          className="text-lg font-semibold text-ink"
        >
          Storyboard &amp; Prompts
        </h2>
        <p className="mt-1 text-sm text-muted">
          Selected concept · {selectedConcept}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={autoEnabled}
            className={secondaryClass}
            onClick={() => {
              const next = !autoEnabled;
              autoEnabledRef.current = next;
              setAutoEnabled(next);
            }}
          >
            Auto-produce: {autoEnabled ? "On" : "Off"}
          </button>
          {autoRunning && (
            <span role="status" className="text-xs text-muted">
              Auto-producing ·{" "}
              {formatElapsed(
                nowTick - (autoStartedAtRef.current ?? nowTick),
              )}{" "}
              elapsed
            </span>
          )}
          {(autoRunning || runId) && (
            <button
              type="button"
              className={secondaryClass}
              onClick={jumpToCurrentActivity}
            >
              Jump to Current Activity
            </button>
          )}
        </div>
      </div>
      {info && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-card border border-line bg-mist p-3 text-xs text-muted">
          <span>
            {info.health.server} · {info.health.status}
          </span>
          <span>
            GPU {info.resources.gpu_busy ? "busy" : "idle"} ·{" "}
            {info.resources.gpu_max_concurrent_jobs} worker
          </span>
          <span>{info.resources.queue_len} queued</span>
          <span>
            {info.resources.free_percent}% memory free ·{" "}
            {info.resources.pressure_level}
          </span>
        </div>
      )}
      {info?.phosphene && (
        <p className="text-xs text-muted">
          Hailuo H3 via Phosphene ·{" "}
          {info.phosphene.available
            ? info.phosphene.gpu_busy || info.phosphene.queue_len > 0
              ? "GPU busy"
              : "available"
            : info.phosphene.error}
        </p>
      )}
      {infoError && (
        <p role="status" className="text-sm text-muted">
          {infoError}
        </p>
      )}
      {(error || project?.error) && (
        <p role="alert" className="text-sm text-ink">
          {error || project?.error}
        </p>
      )}
      {!busy && (project?.status === "failed" || stoppedStage) && (
        <ProcessRecovery
          stage={
            stoppedStage
              ? stageLabel(stoppedStage)
              : project?.status === "failed"
                ? "Mac render"
                : null
          }
          onContinue={continueProcess}
          onRestart={restartProcess}
        />
      )}
      {!board &&
        (project?.status === "planning" ? (
          <p role="status" className="text-sm text-muted">
            Generating the two-scene storyboard with the selected free model.
          </p>
        ) : project?.status === "failed" ? null : (
          <button
            type="button"
            className={buttonClass}
            onClick={onRequestStoryboard}
          >
            Generate storyboard
          </button>
        ))}
      {board && (
        <>
          <div className="space-y-3 text-sm">
            <p className="font-medium text-ink">
              {board.title} · {board.duration_seconds}s · 9:16
            </p>
            <label className="block font-medium">
              Total duration in seconds
              <input
                className={fieldClass}
                type="number"
                min={1}
                max={60}
                step={1}
                value={board.duration_seconds}
                disabled={busy}
                onChange={(event) => {
                  const next = Math.min(
                    60,
                    Math.max(1, Math.round(Number(event.target.value) || 16)),
                  );
                  if (next === board.duration_seconds) return;
                  const fresh = createDefaultMediaStoryboard(next);
                  saveBoard({
                    ...fresh,
                    title: board.title,
                    character_identity: board.character_identity,
                    visual_style: board.visual_style,
                    end_card:
                      board.end_card && fresh.end_card
                        ? {
                            ...fresh.end_card,
                            brand: board.end_card.brand,
                            cta: board.end_card.cta,
                          }
                        : fresh.end_card,
                  });
                }}
              />
            </label>
            <p className="text-muted">
              <strong>Character</strong> · {board.character_identity}
            </p>
            <p className="text-muted">
              <strong>Style</strong> · {board.visual_style}
            </p>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">
              Characters{" "}
              <span className="font-normal text-muted">
                ({boardCharacters.length})
              </span>
            </h3>
            {boardCharacters.length === 0 ? (
              <p className="text-sm text-muted">
                No characters defined yet. Add one inside a scene below — it
                then appears here with its scenes.
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {boardCharacters.map(({ char, scenes }) => (
                  <article
                    key={char.id}
                    className="space-y-2 rounded-card border border-line bg-mist p-3 text-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium text-ink">
                        {char.name || char.id}
                      </p>
                      <span className="rounded-full bg-paper-deep px-2 py-0.5 text-xs text-muted">
                        {char.id}
                      </span>
                    </div>
                    <p className="text-ink">
                      {char.description || "No description yet."}
                    </p>
                    <dl className="space-y-1 text-xs text-muted">
                      {char.ageRange && (
                        <div>
                          <dt className="inline font-medium">Age: </dt>
                          <dd className="inline">{char.ageRange}</dd>
                        </div>
                      )}
                      {char.demographics.length > 0 && (
                        <div>
                          <dt className="inline font-medium">Demographics: </dt>
                          <dd className="inline">
                            {char.demographics.join(", ")}
                          </dd>
                        </div>
                      )}
                      {appearanceSummary(char) && (
                        <div>
                          <dt className="inline font-medium">Appearance: </dt>
                          <dd className="inline">{appearanceSummary(char)}</dd>
                        </div>
                      )}
                      {char.signatureProps.length > 0 && (
                        <div>
                          <dt className="inline font-medium">Signature props: </dt>
                          <dd className="inline">
                            {char.signatureProps.join(", ")}
                          </dd>
                        </div>
                      )}
                      {char.backgroundContext && (
                        <div>
                          <dt className="inline font-medium">Background: </dt>
                          <dd className="inline">{char.backgroundContext}</dd>
                        </div>
                      )}
                      <div>
                        <dt className="inline font-medium">Appears in: </dt>
                        <dd className="inline">{scenes.join(", ")}</dd>
                      </div>
                    </dl>
                  </article>
                ))}
              </div>
            )}
          </div>

          <div
            className="scene-card space-y-3 rounded-card border border-line bg-mist p-3"
            data-processing={
              run?.status === "running" && run.stage === "image"
                ? "true"
                : undefined
            }
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-medium text-ink">Master reference image</p>
              {run?.status === "running" && run.stage === "image" && (
                <span className="processing-chip" role="status">
                  <Loader2 className="size-3 animate-spin" aria-hidden />
                  Rendering reference
                </span>
              )}
            </div>
            {artifacts.image ? (
              <>
                <img
                  className="mx-auto max-h-48 w-auto rounded-card border border-line object-contain"
                  alt="Storyboard reference"
                  src={artifacts.image.url}
                />
                <p className="break-all text-xs text-muted">
                  {artifacts.image.jobId} · {artifacts.image.elapsedSeconds}s
                  generation
                </p>
              </>
            ) : (
              <p className="text-xs text-muted">
                The opening still every independent first scene builds on.
              </p>
            )}
            <button
              type="button"
              className={secondaryClass}
              disabled={busy || !mediaReady || !imageAvailable}
              onClick={() => void generate("image")}
            >
              {artifacts.image ? "Regenerate reference image" : "Generate reference image"}
            </button>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {board.scenes.map((scene, index) => {
              const stage = scene.id as MediaStage;
              const referenceStage = `reference_${scene.id}` as MediaStage;
              const reference =
                artifacts[referenceStage] ??
                (index === 0 ? artifacts.image : undefined);
              const prior =
                index > 0
                  ? artifacts[board.scenes[index - 1]!.id as MediaStage]
                  : undefined;
              const asset = artifacts[stage];
              const approved = asset?.qa?.passed === true;
              const processing =
                run?.status === "running" &&
                (run.stage === stage || run.stage === referenceStage);
              return (
                <article
                  className="scene-card space-y-3 rounded-card border border-line bg-mist p-3"
                  data-processing={processing ? "true" : undefined}
                  key={scene.id}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-medium text-ink">
                      Scene {index + 1} · {scene.start}–{scene.end}s ·{" "}
                      {scene.duration_seconds}s
                    </p>
                    {processing && (
                      <span className="processing-chip" role="status">
                        <Loader2 className="size-3 animate-spin" aria-hidden />
                        {run.stage === referenceStage
                          ? "Rendering reference"
                          : "Rendering scene"}
                      </span>
                    )}
                  </div>
                  {processing && (
                    <>
                      <div className="processing-track" aria-hidden="true">
                        <span
                          style={
                            typeof run.job?.progress === "number"
                              ? {
                                  width: `${Math.max(4, Math.min(100, run.job.progress))}%`,
                                }
                              : undefined
                          }
                        />
                      </div>
                      <p className="text-xs text-muted" role="status">
                        {run.job?.status?.toLowerCase().replaceAll("_", " ") ??
                          "preparing on the Mac"}
                        {run.job?.current_step != null &&
                        run.job?.total_steps != null
                          ? ` · step ${run.job.current_step} of ${run.job.total_steps}`
                          : ""}
                      </p>
                    </>
                  )}
                  <label className="block text-sm font-medium">
                    Video model
                    <select
                      className={fieldClass}
                      value={scene.model}
                      disabled={busy}
                      onChange={(event) =>
                        updateScene(scene.id, {
                          model:
                            event.target.value === H3_VIDEO_MODEL
                              ? H3_VIDEO_MODEL
                              : VIDEO_MODEL,
                        })
                      }
                    >
                      <option value={VIDEO_MODEL} disabled={!ltxAvailable}>
                        {VIDEO_MODEL}
                        {ltxAvailable ? "" : " · unavailable"}
                      </option>
                      <option
                        value={H3_VIDEO_MODEL}
                        disabled={!h3Available}
                        title={info?.phosphene?.error ?? undefined}
                      >
                        Hailuo H3 · Phosphene
                        {h3Available ? "" : " · unavailable"}
                      </option>
                    </select>
                  </label>
                  <label className="block text-sm font-medium">
                    Reference mode
                    <select
                      className={fieldClass}
                      value={scene.reference_mode}
                      disabled={busy || index === 0}
                      onChange={(event) =>
                        updateScene(scene.id, {
                          reference_mode:
                            event.target.value === "previous_scene_last_frame"
                              ? "previous_scene_last_frame"
                              : "independent",
                        })
                      }
                    >
                      <option value="independent">
                        Fresh independent reference
                      </option>
                      {index > 0 && (
                        <option value="previous_scene_last_frame">
                          Continue from previous scene's last frame
                        </option>
                      )}
                    </select>
                  </label>

                  <div className="space-y-2 rounded-card border border-line bg-paper p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-medium text-muted">
                        Characters in this scene
                      </p>
                      <button
                        type="button"
                        className={secondaryClass}
                        disabled={busy}
                        onClick={() => addSceneCharacter(scene.id)}
                      >
                        Add character
                      </button>
                    </div>
                    {(scene.characterRegistry ?? []).length === 0 ? (
                      <p className="text-xs text-muted">
                        None defined — the board character identity above
                        applies.
                      </p>
                    ) : (
                      (scene.characterRegistry ?? []).map((char) => (
                        <div
                          key={char.id}
                          className="space-y-2 border-t border-line pt-2 first:border-t-0 first:pt-0"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-medium text-ink">
                              {char.id}
                            </p>
                            <button
                              type="button"
                              className="text-xs text-danger disabled:opacity-50"
                              disabled={busy}
                              onClick={() =>
                                removeSceneCharacter(scene.id, char.id)
                              }
                            >
                              Remove
                            </button>
                          </div>
                          <label className="block text-xs text-muted">
                            Name
                            <input
                              className={fieldClass}
                              value={char.name}
                              disabled={busy}
                              placeholder="e.g., Mara the traveler"
                              onChange={(event) =>
                                updateSceneCharacter(scene.id, char.id, {
                                  name: event.target.value,
                                })
                              }
                            />
                          </label>
                          <label className="block text-xs text-muted">
                            Description
                            <textarea
                              className={fieldClass}
                              rows={2}
                              value={char.description}
                              disabled={busy}
                              placeholder="Appearance, personality and wardrobe that must stay consistent…"
                              onChange={(event) =>
                                updateSceneCharacter(scene.id, char.id, {
                                  description: event.target.value,
                                })
                              }
                            />
                          </label>
                          <label className="block text-xs text-muted">
                            Age range
                            <input
                              className={fieldClass}
                              value={char.ageRange}
                              disabled={busy}
                              placeholder="e.g., 25-40"
                              onChange={(event) =>
                                updateSceneCharacter(scene.id, char.id, {
                                  ageRange: event.target.value,
                                })
                              }
                            />
                          </label>
                          {appearanceSummary(char) && (
                            <p className="text-xs text-muted">
                              {appearanceSummary(char)}
                            </p>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  {(
                    [
                      ["Reference prompt", "reference_prompt"],
                      ["Action prompt", "prompt"],
                      ["Camera", "camera"],
                      ["Environment", "environment"],
                      ["Composition", "composition"],
                      ["Character consistency", "consistency"],
                      ["Negative prompt", "negative_prompt"],
                    ] as const
                  ).map(([label, key]) => (
                    <label className="block text-sm font-medium" key={key}>
                      {label}
                      <textarea
                        className={fieldClass}
                        rows={key === "prompt" ? 4 : 2}
                        value={scene[key]}
                        maxLength={key === "negative_prompt" ? 1000 : 2000}
                        disabled={busy}
                        onChange={(event) =>
                          updateScene(scene.id, { [key]: event.target.value })
                        }
                      />
                    </label>
                  ))}
                  <p className="text-xs text-muted">
                    Reference ·{" "}
                    {scene.reference_mode === "independent"
                      ? "fresh scene image"
                      : `last frame of ${board.scenes[index - 1]?.id}`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={secondaryClass}
                      disabled={busy || !mediaReady || !imageAvailable}
                      onClick={() => void generate(referenceStage)}
                    >
                      {reference
                        ? "Regenerate reference"
                        : "Generate reference"}
                    </button>
                    <button
                      type="button"
                      className={secondaryClass}
                      disabled={
                        busy ||
                        !videoReady ||
                        (scene.reference_mode === "independent"
                          ? !reference
                          : !prior)
                      }
                      onClick={() => void generate(stage)}
                    >
                      {asset ? "Regenerate" : "Generate"} scene
                    </button>
                  </div>
                  {reference && (
                    <img
                      className="mx-auto max-h-48 w-auto rounded-card border border-line object-contain"
                      alt={`Reference for ${scene.id}`}
                      src={reference.url}
                    />
                  )}
                  {asset && (
                    <>
                      <video
                        src={asset.url}
                        controls
                        playsInline
                        preload="metadata"
                        className="mx-auto max-h-64 max-w-full rounded-card"
                        aria-label={`Scene ${index + 1} preview`}
                      />
                      <p className="break-all text-xs text-muted">
                        {asset.providerJobId
                          ? `Hailuo H3 job ${asset.providerJobId} · `
                          : ""}
                        {asset.jobId} · {asset.duration}s
                        {asset.elapsedSeconds !== null
                          ? ` · ${asset.elapsedSeconds}s generation`
                          : ""}
                      </p>
                      <button
                        type="button"
                        className={secondaryClass}
                        disabled={busy}
                        onClick={() => approveScene(scene.id)}
                      >
                        {approved
                          ? "Visually approved"
                          : "Approve after visual review"}
                      </button>
                    </>
                  )}
                </article>
              );
            })}
          </div>
          <p className="text-sm text-muted">
            Each generated clip is checked for duration, portrait resolution,
            frame rate, black frames and freezes. Watch each clip and approve
            its visual quality before the final export is enabled. Three sampled
            frames are sent to the configured Grok vision model for automated
            anatomy, motion, continuity and storyboard checks.
          </p>
          {board.end_card && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium">
                End-card brand
                <input
                  className={fieldClass}
                  value={board.end_card.brand}
                  maxLength={100}
                  disabled={busy}
                  onChange={(event) =>
                    saveBoard({
                      ...board,
                      end_card: { ...board.end_card!, brand: event.target.value },
                    })
                  }
                />
              </label>
              <label className="block text-sm font-medium">
                End-card call to action
                <input
                  className={fieldClass}
                  value={board.end_card.cta}
                  maxLength={200}
                  disabled={busy}
                  onChange={(event) =>
                    saveBoard({
                      ...board,
                      end_card: { ...board.end_card!, cta: event.target.value },
                    })
                  }
                />
              </label>
            </div>
          )}
          {info?.preset === "disabled" && (
            <p className="text-sm text-muted">
              Video generation is waiting for a verified Mac portrait preset.
            </p>
          )}
          {info?.preset === "verify" && (
            <p className="text-sm text-muted">
              Validation mode · request native 8-second clips first; if their
              measured duration is short, continue from the last frame and
              compose measured clips to exactly 8 seconds.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={buttonClass}
              disabled={
                busy ||
                !board.scenes.every(
                  (scene) => artifacts[scene.id as MediaStage]?.qa?.passed,
                )
              }
              onClick={() => void generate("final")}
            >
              {info?.preset === "verify"
                ? "Validate complete video"
                : artifacts.final
                  ? "Regenerate complete video"
                  : "Generate complete video"}
            </button>
            {project?.mediaExportRetryId && !runId && (
              <button
                type="button"
                className={secondaryClass}
                disabled={busy}
                onClick={() => void retryExport()}
              >
                Retry export
              </button>
            )}
            {runId && (
              <button
                type="button"
                className={secondaryClass}
                disabled={cancelling || run?.status === "cancelling"}
                onClick={() => void cancel()}
              >
                {cancelling || run?.status === "cancelling"
                  ? "Cancelling…"
                  : "Cancel render"}
              </button>
            )}
          </div>
          {starting && (
            <p role="status" className="text-sm text-muted">
              Submitting to the Mac API…
            </p>
          )}
          {run && (
            <div
              ref={runCardRef}
              role="status"
              className="scene-card scroll-mt-24 space-y-1 rounded-card border border-line bg-mist p-3 text-sm text-muted"
              data-processing={run.status === "running" ? "true" : undefined}
            >
              <p>
                {stageLabel(run.stage)} ·{" "}
                {run.sceneIndex && run.sceneCount
                  ? `scene ${run.sceneIndex} of ${run.sceneCount} · `
                  : ""}
                {run.status === "running"
                  ? (run.job?.status.toLowerCase().replaceAll("_", " ") ??
                    "preparing")
                  : run.status}
              </p>
              {run.status === "cancelling" && (
                <p className="text-xs">
                  Waiting for the Mac to release the current job.
                </p>
              )}
              {run.job && (
                <p className="break-all text-xs">
                  {run.job.id}
                  {run.job.elapsed_seconds == null
                    ? ""
                    : ` · ${run.job.elapsed_seconds}s elapsed`}
                </p>
              )}
              {run.status === "running" &&
                typeof run.job?.progress === "number" && (
                  <progress
                    max={100}
                    value={run.job.progress}
                    aria-label="Mac job progress"
                  />
                )}
              {run.status === "running" &&
                run.job?.current_step != null &&
                run.job.total_steps != null && (
                  <p className="text-xs">
                    Step {run.job.current_step} of {run.job.total_steps}
                  </p>
                )}
            </div>
          )}
          {(run?.logs ?? project?.mediaLogs ?? []).length > 0 && (
            <ol className="max-h-48 space-y-1 overflow-y-auto rounded-card border border-line p-3 text-xs text-muted">
              {(run?.logs ?? project?.mediaLogs ?? []).map((entry, index) => (
                <li key={`${entry.at}-${entry.stage}-${index}`}>
                  <time dateTime={entry.at}>
                    {new Date(entry.at).toLocaleTimeString()}
                  </time>
                  {" · "}
                  {entry.sceneId ? `${entry.sceneId} · ` : ""}
                  {entry.message}
                </li>
              ))}
            </ol>
          )}
          {artifacts.final && (
            <div
              className="scene-card space-y-3"
              data-processing={
                run?.status === "running" && run.stage === "final"
                  ? "true"
                  : undefined
              }
            >
              <p className="text-sm text-muted">
                Final MP4 · {artifacts.final.duration}s ·{" "}
                {artifacts.final.width} × {artifacts.final.height} ·{" "}
                {artifacts.final.jobId}
              </p>
              <video
                src={artifacts.final.url}
                controls
                playsInline
                preload="metadata"
                className="reel-frame mx-auto"
                aria-label="Final video preview"
              />
              <p className="text-center">
                <a
                  href={artifacts.final.url}
                  download="nomadguard-final-ad.mp4"
                  className="inline-flex min-h-11 items-center rounded-full bg-navy px-4 py-2 text-sm text-on-navy"
                >
                  Download MP4
                </a>
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
