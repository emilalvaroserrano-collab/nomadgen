import { MediaStoryboardPanel } from "@/components/media-storyboard-panel";
import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Check,
  Clapperboard,
  Compass,
  Download,
  Film,
  LayoutPanelTop,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { buildProcessSteps, ProcessRail } from "@/components/process-rail";
import { ProcessRecovery } from "@/components/process-recovery";
import { AngleCard, StrategySelectionSummary } from "@/components/creative-strategy-cards";
import { generateStill, previewNarration, startImagineVideo, pollImagineVideo, listVideoModels, AUTO_VIDEO_MODEL } from "@/lib/nomadguard/api";
import type { VideoModel, VideoProviderId } from "@/lib/nomadguard/api";
import { composeCommercialVideoPrompt, craftStillPrompt } from "@/lib/nomadguard/strategy";
import type { CreativeStrategy, StrategyMetrics } from "@/lib/nomadguard/creative-strategy";
import type { CreativeQa, QaReport, Storyboard, Strategy } from "@/lib/nomadguard/types";
import type { ProductionHandoff } from "@/lib/nomadguard/strategy";

const AGENTS = {
  director: { name: "Creative Director", icon: Clapperboard },
  strategist: { name: "Marketing Strategist", icon: Compass },
  story: { name: "Storyboard Director", icon: LayoutPanelTop },
  visual: { name: "Visual Designer", icon: Sparkles },
  video: { name: "Video Production Engine", icon: Film },
  audio: { name: "Audio Producer", icon: AudioLines },
  qa: { name: "Quality Assurance", icon: ShieldCheck },
} as const;

export type StudioModel = {
  demo: boolean;
  projectId?: string;
  hasMediaStoryboard?: boolean;
  hasVerifiedMedia?: boolean;
  name: string;
  briefText: string;
  strategy: Strategy | null;
  creativeStrategy?: CreativeStrategy | null;
  strategyMetrics?: StrategyMetrics | null;
  storyboard: Storyboard | null;
  videoUrl: string | null;
  narrationUrl?: string | null;
  qa: QaReport | null;
  status: string;
  error: string | null;
  providerJobId?: string | null;
  onPatchStoryboard?: (board: Storyboard) => void;
  onVideo?: (url: string, providerJobId: string) => void;
  onStatus?: (status: StudioModel["status"], error?: string | null, providerJobId?: string | null) => void;
  onStrategyCompleted?: (handoff: ProductionHandoff) => void;
  onRevise?: (note: string) => Promise<void>;
};
function Agent({ id, children }: { id: keyof typeof AGENTS; children: React.ReactNode }) {
  const agent = AGENTS[id];
  const Icon = agent.icon;
  // Icon + name on their own row, content full-width below: every block in
  // the column (agent cards, rail, panels, preview) then shares the exact
  // same left and right edges instead of agent content sitting 3rem in.
  return (
    <article className="min-w-0">
      <div className="flex items-center gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-navy text-on-navy">
          <Icon className="size-4" aria-hidden />
        </div>
        <p className="text-xs font-medium tracking-wide text-emerald">{agent.name}</p>
      </div>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-ink">{children}</div>
    </article>
  );
}

function Score({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs text-muted">
        <span>{label}</span>
        <span className="tabular-nums text-ink">{value.toFixed(1)}</span>
      </div>
      <div className="score-bar">
        <span style={{ width: `${Math.max(0, Math.min(10, value)) * 10}%` }} />
      </div>
    </div>
  );
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function StudioView({ model, onRequestMediaStoryboard }: {
  model: StudioModel;
  onRequestMediaStoryboard?: () => void;
}) {
  const macMedia = Boolean(model.projectId && model.creativeStrategy);
  const [selected, setSelected] = useState(model.strategy?.selectedAngleId ?? "");
  const [busyScene, setBusyScene] = useState<string | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [videoBusy, setVideoBusy] = useState(model.status === "generating");
  const [videoModel, setVideoModel] = useState<string>(AUTO_VIDEO_MODEL);
  const [videoModels, setVideoModels] = useState<(VideoModel & { configured: boolean })[]>([]);
  const [activeProvider, setActiveProvider] = useState<VideoProviderId | null>(null);
  const [note, setNote] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [failedStage, setFailedStage] = useState<string | null>(null);
  const [confirmVideo, setConfirmVideo] = useState(false);
  const pollRef = useRef<number | null>(null);
  const outputVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setSelected(model.strategy?.selectedAngleId ?? "");
  }, [model.strategy?.selectedAngleId]);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  useEffect(() => {
    if (!macMedia && model.status === "generating" && model.providerJobId && !model.videoUrl) {
      void watch(model.providerJobId);
    }
    // resume only when the job id appears
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.providerJobId, model.status, macMedia]);

  async function watch(providerJobId: string) {
    if (pollRef.current) window.clearInterval(pollRef.current);
    const tick = async () => {
      const result = await pollImagineVideo({ data: { providerJobId } });
      if (!result.ok) {
        setLocalError(result.error);
        return;
      }
      if (result.done && result.outputUrl) {
        if (pollRef.current) window.clearInterval(pollRef.current);
        setVideoBusy(false);
        model.onVideo?.(result.outputUrl, providerJobId);
        model.onStatus?.("ready", null, providerJobId);
      } else if (result.failed) {
        if (pollRef.current) window.clearInterval(pollRef.current);
        setVideoBusy(false);
        setFailedStage("Video render");
        model.onStatus?.("failed", result.error || "Video generation failed.", providerJobId);
      }
    };
    await tick();
    pollRef.current = window.setInterval(() => void tick(), 4000);
  }

  async function enterOutputFullscreen() {
    const video = outputVideoRef.current;
    if (!video) return;
    setLocalError(null);
    if (typeof video.requestFullscreen !== "function") {
      setLocalError("Fullscreen playback is not supported by this browser.");
      return;
    }
    try {
      await video.requestFullscreen();
    } catch (cause) {
      setLocalError(
        cause instanceof Error
          ? `Could not enter fullscreen: ${cause.message}`
          : "Could not enter fullscreen playback.",
      );
    }
  }

  async function regenerateStill(sceneId: string, promptText: string) {
    if (!model.storyboard || !model.onPatchStoryboard) return;
    const scene = model.storyboard.scenes.find((item) => item.id === sceneId);
    if (!scene) return;
    setBusyScene(sceneId);
    setLocalError(null);
    const prompt = craftStillPrompt(model.storyboard, { ...scene, imagePrompt: promptText });
    const result = await generateStill({
      data: { prompt, aspectRatio: model.storyboard.aspectRatio },
    }).catch((cause: unknown) => ({
      ok: false as const,
      error: cause instanceof Error ? cause.message : "The Mac image request failed.",
    }));
    setBusyScene(null);
    if (!result.ok) {
      setLocalError(result.error);
      return;
    }
    model.onPatchStoryboard({
      ...model.storyboard,
      scenes: model.storyboard.scenes.map((item) =>
        item.id === sceneId ? { ...item, imagePrompt: prompt, still: result.url } : item,
      ),
    });
  }

  async function playVoice(text: string) {
    setVoiceBusy(true);
    setLocalError(null);
    const result = await previewNarration({ data: { text, voiceId: "ara" } });
    setVoiceBusy(false);
    if (!result.ok) {
      setLocalError(result.error);
      return;
    }
    const audio = new Audio(`data:${result.mime};base64,${result.base64}`);
    await audio.play();
  }

  async function beginVideo() {
    if (!model.storyboard || videoBusy) return;
    setConfirmVideo(false);
    setVideoBusy(true);
    setLocalError(null);
    try {
      const started = await startImagineVideo({
        data: {
          prompt: composeCommercialVideoPrompt(model.storyboard),
          duration: model.storyboard.duration,
          aspectRatio: model.storyboard.aspectRatio,
          model: videoModel,
        },
      });
      if (!started.ok) throw new Error(started.error);
      model.onStatus?.("generating", null, started.providerJobId);
      // The provider job effect owns polling; do not start a second poller here.
    } catch (error) {
      setVideoBusy(false);
      const message = error instanceof Error ? error.message : "Video submission failed.";
      setLocalError(message);
      setFailedStage("Video submission");
      model.onStatus?.("failed", message, null);
    }
  }

  // Continue = resume where the cloud process stopped. With a persisted
  // provider job id that means polling that same job again (never submitting
  // a second paid generation); without one it resubmits the video render.
  function continueCloudProcess() {
    if (pollRef.current) window.clearInterval(pollRef.current);
    setLocalError(null);
    setFailedStage(null);
    if (model.providerJobId && !model.videoUrl) {
      setVideoBusy(true);
      model.onStatus?.("generating", null, model.providerJobId);
      void watch(model.providerJobId);
    } else if (model.storyboard) {
      void beginVideo();
    } else {
      model.onStatus?.("planning", null, null);
    }
  }

  // Restart = drop the failed provider job and submit a fresh render.
  function restartCloudProcess() {
    if (pollRef.current) window.clearInterval(pollRef.current);
    setVideoBusy(false);
    setLocalError(null);
    setFailedStage(null);
    setConfirmVideo(false);
    model.onStatus?.("planned", null, null);
    if (model.storyboard) {
      void beginVideo();
    } else {
      model.onStatus?.("planning", null, null);
    }
  }

  useEffect(() => {
    let cancelled = false;
    if (macMedia) return;
    void listVideoModels({})
      .then((data) => {
        if (cancelled) return;
        setVideoModels(data.models);
        setActiveProvider(data.activeProvider);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [macMedia]);

  const selectedAngle = model.strategy?.angles.find((angle) => angle.id === selected) ?? model.strategy?.angles[0];
  const error = localError || model.error;
  // Defensive defaults: persisted/Firebase storyboards predating
  // characterRegistry (or partially synced) must never crash the studio.
  const storyboardCharacters = model.storyboard?.characterRegistry ?? [];
  const storyboardContinuityRules = model.storyboard?.continuityRules ?? [];
  const storyboardScenes = model.storyboard?.scenes ?? [];
  // The vertical film preview stays hidden until video generation has started
  // (cloud render submitted, a Mac media run is generating, or a finished
  // video exists — the demo project always has one). It then lives at the
  // bottom of the single vertical column instead of a right-hand rail.
  const videoStarted = videoBusy || model.status === "generating" || Boolean(model.videoUrl);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-4 sm:py-6">
      <section className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            {model.demo ? (
              <p className="text-xs font-medium tracking-wide text-emerald">Demo · produced advertisement</p>
            ) : (
              <p className="text-xs font-medium tracking-wide text-muted">Live project</p>
            )}
            <h1 className="text-2xl text-ink sm:text-3xl">{model.name}</h1>
          </div>
        </div>

        <ProcessRail
          steps={buildProcessSteps({
            demo: model.demo,
            status: model.status,
            briefText: model.briefText,
            strategy: model.strategy,
            creativeStrategy: model.creativeStrategy ?? null,
            storyboard: model.storyboard,
            macMedia,
            hasMediaStoryboard: model.hasMediaStoryboard,
            hasVerifiedMedia: model.hasVerifiedMedia,
            videoUrl: model.videoUrl,
            qa: model.qa,
            providerJobId: model.providerJobId,
            error: model.error,
            busyScene,
            videoBusy: !macMedia && videoBusy,
          })}
        />

        {!macMedia && model.status === "planning" && !model.strategy && (
          <div className="space-y-3" aria-hidden="true">
            <div className="skeleton h-24" />
            <div className="skeleton h-36" />
            <div className="skeleton h-28" />
          </div>
        )}
        {!
          model.strategy
          && !model.creativeStrategy
          && model.status !== "generating"
        && (
          <div className="rounded-card border border-line bg-mist p-4 text-sm mb-4">
            <p className="font-medium text-ink">No creative strategy yet</p>
            <p className="text-muted">Generate one from the creative strategy stage to see three angles and a recommended concept.</p>
          </div>
        )}
        {error && (
          <p className="rounded-card border border-danger/30 bg-mist px-4 py-3 text-sm text-danger" role="alert">
            {error}
          </p>
        )}

        {!macMedia && !model.demo && model.status === "failed" && (
          <ProcessRecovery
            stage={failedStage}
            onContinue={continueCloudProcess}
            onRestart={restartCloudProcess}
            busy={videoBusy}
          />
        )}

        <Agent id="director">
          <p>I am working from your brief, not from a stock template.</p>
          <p className="rounded-card bg-mist px-4 py-3 text-muted">{model.briefText}</p>
        </Agent>

        {model.creativeStrategy && (
          <Agent id="strategist">
            <p>
              I generated {model.creativeStrategy.angles.length} advertising angles. The recommended concept is
              highlighted.
            </p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {model.creativeStrategy.angles.map((angle, index) => (
                <AngleCard
                  key={angle.name}
                  angle={angle}
                  index={index}
                  selected={angle.name === model.creativeStrategy?.selected_concept.name}
                />
              ))}
            </div>
            <StrategySelectionSummary selection={model.creativeStrategy.selected_concept} />
            {model.strategyMetrics && (
              <p className="text-xs text-muted">
                Generated with {model.strategyMetrics.provider} · {model.strategyMetrics.model}
                {model.strategyMetrics.totalMs !== undefined ? ` in ${(model.strategyMetrics.totalMs / 1000).toFixed(1)}s` : ""}.
                Measured, not estimated.
              </p>
            )}
          </Agent>
        )}

        {model.strategy && !model.creativeStrategy && (
          <Agent id="strategist">
            <p>I generated {model.strategy.angles.length} advertising angles. Choose one if you want a different emphasis. The recommended concept is already selected.</p>
            <div className="grid gap-3">
              {model.strategy.angles.map((angle) => {
                const active = angle.id === (selected || model.strategy?.selectedAngleId);
                return (
                  <button
                    key={angle.id}
                    type="button"
                    onClick={() => setSelected(angle.id)}
                    className={`flex h-40 flex-col overflow-hidden rounded-card border px-4 py-3 text-left ${active ? "border-emerald bg-mist" : "border-line bg-paper"}`}
                  >
                    <span className="flex shrink-0 items-center justify-between gap-2">
                      <span className="font-medium">{angle.name}</span>
                      {active && <Check className="size-4 shrink-0 text-emerald" aria-label="Selected" />}
                    </span>
                    <span className="mt-1 block min-h-0 flex-1 overflow-y-auto pr-1 text-muted overscroll-contain">
                      {angle.concept}
                    </span>
                    <span className="mt-2 block shrink-0 text-xs text-muted">
                      Hook {angle.scores.hookStrength} · Audience {angle.scores.audienceRelevance} · Brand{" "}
                      {angle.scores.brandAlignment} · Feasible {angle.scores.visualFeasibility}
                    </span>
                  </button>
                );
              })}
            </div>
          </Agent>
        )}

        {model.strategy && selectedAngle && !model.creativeStrategy && (
          <Agent id="director">
            <p>
              I recommend “{selectedAngle.name}.” {model.strategy.selectionReason}
            </p>
            <p className="text-muted">{model.strategy.expectedAdvertisingStrength}</p>
            {model.strategy.creativeRisks.length > 0 && (
              <ul className="list-disc space-y-1 pl-4 text-muted">
                {model.strategy.creativeRisks.map((risk) => (
                  <li key={risk}>{risk}</li>
                ))}
              </ul>
            )}
          </Agent>
        )}

        {macMedia && model.projectId && model.creativeStrategy && (
          <MediaStoryboardPanel
            projectId={model.projectId}
            selectedConcept={model.creativeStrategy.selected_concept.name}
            onRequestStoryboard={onRequestMediaStoryboard}
          />
        )}

        {!macMedia && model.storyboard && (
          <Agent id="story">
            <p>
              {model.storyboard.title}. {model.storyboard.duration}s · {model.storyboard.aspectRatio} ·{" "}
              {model.storyboard.visualStyle}
            </p>
            {storyboardCharacters.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium tracking-wide text-emerald">
                  Characters ({storyboardCharacters.length})
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {storyboardCharacters.map((person) => (
                    <article
                      key={person.id}
                      className="space-y-1 rounded-card border border-line bg-mist p-3"
                    >
                      <p className="text-xs font-medium text-muted">{person.id}</p>
                      <p className="text-ink">{person.description}</p>
                    </article>
                  ))}
                </div>
                {storyboardContinuityRules.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-muted">
                    {storyboardContinuityRules.map((rule) => (
                      <li key={rule}>{rule}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="grid gap-3">
              {storyboardScenes.map((scene, index) => (
                <article key={scene.id} className="overflow-hidden rounded-card border border-line bg-mist">
                  <div className="grid gap-3 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
                    {scene.still ? (
                      <img src={scene.still} alt="" loading="lazy" className="h-40 w-full object-cover sm:h-full" />
                    ) : busyScene === scene.id ? (
                      <div className="skeleton h-40" />
                    ) : (
                      <div className="flex h-40 items-center justify-center bg-paper-deep text-xs text-muted">No still yet</div>
                    )}
                    <div className="space-y-2 px-3 py-3">
                      <p className="text-xs font-medium tracking-wide text-emerald">
                        Scene {index + 1} · {scene.start}s–{scene.end}s · {scene.purpose}
                      </p>
                      <p>{scene.description}</p>
                      <p className="text-muted">Camera: {scene.camera}</p>
                      <p className="text-muted">Voice: {scene.voiceover || "—"}</p>
                      {scene.onScreenText && <p className="text-muted">On screen: {scene.onScreenText}</p>}
                      {!model.demo && (
                        <button
                          type="button"
                          disabled={busyScene === scene.id}
                          onClick={() => void regenerateStill(scene.id, scene.imagePrompt)}
                          className="rounded-full border border-line px-3 py-2 text-xs"
                        >
                          {busyScene === scene.id ? "Thinking..." : "Generate still"}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </Agent>
        )}

        {!macMedia && model.storyboard && (
          <Agent id="audio">
            <p>{model.storyboard.narration}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void playVoice(model.storyboard?.narration ?? "")}
                disabled={voiceBusy}
                className="rounded-full bg-navy px-4 py-2 text-sm text-on-navy disabled:opacity-60"
              >
                {voiceBusy ? "Preparing voice…" : "Preview narration"}
              </button>
              {model.narrationUrl && (
                <a className="rounded-full border border-line px-4 py-2 text-sm" href={model.narrationUrl} download>
                  Download recorded voice
                </a>
              )}
            </div>
          </Agent>
        )}

        {model.qa?.creative && <QaBlock creative={model.qa.creative} technical={model.qa} />}

        {!macMedia && !model.demo && model.storyboard && model.status !== "generating" && !model.videoUrl && (
          <Agent id="video">
            <p>
              Storyboard is ready. A scene still is sent as the opening frame when one exists. This spends credits and is never faked if it fails.
            </p>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Video model</span>
              <select
                value={videoModel}
                onChange={(e) => setVideoModel(e.target.value)}
                className="w-full rounded-card border border-line bg-paper px-3 py-2 text-sm"
              >
                <option value={AUTO_VIDEO_MODEL}>
                  Auto — active + available{activeProvider ? ` (${activeProvider})` : ""}
                </option>
                {videoModels.map((m) => (
                  <option key={m.id} value={m.id} disabled={!m.configured} title={m.note}>
                    {m.label}{m.configured ? "" : " — not configured"}
                  </option>
                ))}
              </select>
            </label>
            {confirmVideo ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void beginVideo()} className="rounded-full bg-emerald px-4 py-2 text-sm text-on-navy">
                  Start real render
                </button>
                <button type="button" onClick={() => setConfirmVideo(false)} className="rounded-full border border-line px-4 py-2 text-sm">
                  Cancel
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmVideo(true)} className="rounded-full bg-navy px-4 py-2 text-sm text-on-navy">
                Generate video
              </button>
            )}
          </Agent>
        )}

        {!macMedia && videoBusy && (
          <Agent id="video">
            <p aria-live="polite">
              Thinking<span className="thinking-dots" aria-hidden="true" /> You can leave this page. The job is kept so it will not be submitted twice.
            </p>
          </Agent>
        )}

        {model.onRevise && (
          <form
            className="rounded-card border border-line bg-mist p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!note.trim()) return;
              void model.onRevise?.(note.trim()).then(() => setNote(""));
            }}
          >
            <label className="block text-xs font-medium text-muted" htmlFor="revise">
              Revise the advertisement
            </label>
            <textarea
              id="revise"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Make the opening hook quieter, or strengthen the CTA."
              className="mt-2 min-h-20 w-full resize-none bg-transparent text-sm outline-none"
            />
            <button type="submit" className="rounded-full bg-navy px-4 py-2 text-sm text-on-navy">
              Revise plan
            </button>
          </form>
        )}
        {videoStarted && (
          <div className="rounded-card border border-line bg-mist p-3">
            <div className="mx-auto overflow-hidden rounded-xl">
              {model.videoUrl ? (
                <video ref={outputVideoRef} className="reel-frame mx-auto" controls playsInline preload="metadata" poster={model.demo ? "/demo/thumbnail.jpg" : undefined} src={model.videoUrl} />
              ) : (
                <div className="reel-frame mx-auto flex items-center justify-center px-6 text-center text-sm text-on-navy" role="status">
                  Rendering the vertical film… it appears here when the render finishes.
                </div>
              )}
            </div>
            {model.videoUrl && (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void enterOutputFullscreen()}
                  className="rounded-full border border-line px-3 py-3 text-sm"
                >
                  Full screen
                </button>
                <a
                  href={model.videoUrl}
                  download={model.demo || model.hasVerifiedMedia ? "nomadguard-final-ad.mp4" : undefined}
                  className="flex items-center justify-center gap-2 rounded-full bg-navy px-3 py-3 text-sm text-on-navy"
                >
                  <Download className="size-4" /> Download MP4
                </a>
              </div>
            )}
            {model.qa?.technical && model.videoUrl && (
              <dl className="mt-4 space-y-1 text-xs text-muted">
                <div className="flex justify-between gap-3">
                  <dt>Duration</dt>
                  <dd className="tabular-nums text-ink">{model.qa.technical.duration ?? "—"}s</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Resolution</dt>
                  <dd className="text-ink">{model.qa.technical.resolution}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Video</dt>
                  <dd className="text-ink">{model.qa.technical.videoCodec}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Audio</dt>
                  <dd className="text-ink">{model.qa.technical.audioCodec}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Technical QA</dt>
                  <dd className="text-ink">{model.qa.technical.valid ? "Passed" : "Review"}</dd>
                </div>
              </dl>
            )}
            {model.qa?.technical?.notes && <p className="mt-3 text-xs text-muted">{model.qa.technical.notes}</p>}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {model.strategy && (
            <button type="button" className="rounded-full border border-line px-3 py-2 text-xs" onClick={() => downloadJson("strategy.json", model.strategy)}>
              Strategy JSON
            </button>
          )}
          {model.creativeStrategy && (
            <button type="button" className="rounded-full border border-line px-3 py-2 text-xs" onClick={() => downloadJson("creative-strategy.json", model.creativeStrategy)}>
              Strategy JSON
            </button>
          )}
          {!macMedia && model.storyboard && (
            <button type="button" className="rounded-full border border-line px-3 py-2 text-xs" onClick={() => downloadJson("storyboard.json", model.storyboard)}>
              Storyboard JSON
            </button>
          )}
          {model.qa && (
            <button type="button" className="rounded-full border border-line px-3 py-2 text-xs" onClick={() => downloadJson("qa-report.json", model.qa)}>
              QA JSON
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function QaBlock({ creative, technical }: { creative: CreativeQa; technical: QaReport }) {
  return (
    <Agent id="qa">
      <p>
        Technical checks {technical.technical.valid ? "passed" : "need review"}. Creative overall score{" "}
        <span className="tabular-nums">{creative.overallScore.toFixed(1)}</span>/10
        {creative.passed ? " — above the 7.5 acceptance line." : " — below the acceptance line. This is not marked as passed."}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Score label="Realism" value={creative.realism} />
        <Score label="Consistency" value={creative.visualConsistency} />
        <Score label="Brief" value={creative.briefAdherence} />
        <Score label="Hook" value={creative.hookStrength} />
        <Score label="Commercial quality" value={creative.advertisingQuality} />
        <Score label="CTA readability" value={creative.ctaReadability} />
      </div>
      {creative.evaluationScope && <p className="text-muted">{creative.evaluationScope}</p>}
      {creative.issues.length > 0 && (
        <ul className="list-disc space-y-1 pl-4 text-muted">
          {creative.issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted">Scores are heuristics from the review model, not a forecast of advertising performance.</p>
    </Agent>
  );
}
