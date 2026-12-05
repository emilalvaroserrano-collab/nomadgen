import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Shell } from "@/components/shell";
import { StrategyStream } from "@/components/strategy-stream";
import { StudioView, type StudioModel } from "@/components/studio-view";
import { generateStoryboard, planAdvertisement } from "@/lib/nomadguard/api";
import { settlePlanRequest } from "@/lib/nomadguard/planning";
import { useStudio, type StudioProject } from "@/lib/nomadguard/store";
import { firebaseAuth, persistVideoToFirebase } from "@/lib/firebase";
import {
  DEMO_ID,
  type QaReport,
  type Storyboard,
  type Strategy,
} from "@/lib/nomadguard/types";

export const Route = createFileRoute("/studio/$projectId")({
  component: StudioPage,
});

function StudioPage() {
  const { projectId } = Route.useParams();
  if (projectId === DEMO_ID) return <DemoStudio />;
  return <LiveStudio key={projectId} id={projectId} />;
}

function DemoStudio() {
  const [strategy, setStrategy] = useState<Strategy | null>(null);
  const [storyboard, setStoryboard] = useState<Storyboard | null>(null);
  const [qa, setQa] = useState<QaReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      fetch("/demo/strategy.json").then((response) => response.json()),
      fetch("/demo/storyboard.json").then((response) => response.json()),
      fetch("/demo/qa-report.json").then((response) => response.json()),
    ])
      .then(([nextStrategy, nextStoryboard, nextQa]) => {
        if (cancelled) return;
        setStrategy(nextStrategy as Strategy);
        setStoryboard(nextStoryboard as Storyboard);
        setQa(nextQa as QaReport);
      })
      .catch(() => {
        if (!cancelled) setError("The completed example could not be loaded.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const model: StudioModel = {
    demo: true,
    name: storyboard?.title || "NomadGuard — Travel with confidence",
    briefText:
      "Create a premium 12-second advertisement for NomadGuard showing how travelers can feel confident when unexpected travel disruptions occur.",
    strategy,
    storyboard,
    videoUrl: "/demo/final-ad.mp4",
    narrationUrl: "/demo/narration.mp3",
    qa,
    status: "ready",
    error,
  };

  return (
    <Shell>
      <StudioView model={model} />
    </Shell>
  );
}

function LiveStudio({ id }: { id: string }) {
  const project = useStudio((state) => state.projects[id]);
  const patch = useStudio((state) => state.patch);
  const [hydrated, setHydrated] = useState(false);
  const storyboardRequest = useRef<string | null>(null);
  const needsStrategy =
    Boolean(project) &&
    !project?.strategy &&
    !project?.creativeStrategy &&
    (project?.status === "planning" || project?.status === "failed");

  useEffect(() => {
    void Promise.resolve(useStudio.persist.rehydrate()).finally(() =>
      setHydrated(true),
    );
  }, []);

  function requestStoryboard() {
    if (!project?.creativeStrategy || storyboardRequest.current === id) return;
    storyboardRequest.current = id;
    patch(id, { status: "planning", error: null });
    void generateStoryboard({
      data: {
        brief: project.briefText,
        strategy: project.creativeStrategy,
        durationSeconds: project.duration,
        preferredModel: project.strategyMetrics
          ? {
              providerID: project.strategyMetrics.provider,
              id: project.strategyMetrics.model,
              ...(project.strategyMetrics.variant ? { variant: project.strategyMetrics.variant } : {}),
            }
          : null,
      },
    })
      .then((result) => {
        if (!result.ok) throw new Error(result.error);
        patch(id, {
          mediaStoryboard: result.storyboard,
          duration: result.storyboard.duration_seconds,
          aspectRatio: result.storyboard.aspect_ratio,
          model: result.model,
          status: "planned",
          error: null,
        });
      })
      .catch((error: unknown) => {
        patch(id, {
          status: "failed",
          error: error instanceof Error ? error.message : "Storyboard generation failed.",
        });
      })
      .finally(() => {
        storyboardRequest.current = null;
      });
  }

  useEffect(() => {
    if (project?.creativeStrategy && !project.mediaStoryboard &&
        ["planning", "planned"].includes(project.status)) requestStoryboard();
    // The persisted project transitions trigger the initial storyboard request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  if (!hydrated) {
    return (
      <Shell>
        <div className="mx-auto max-w-xl space-y-3 px-4 py-10">
          <p className="text-sm text-muted">
            Thinking
            <span className="thinking-dots" aria-hidden="true" />
          </p>
          <div className="skeleton h-24" />
          <div className="skeleton h-40" />
        </div>
      </Shell>
    );
  }

  if (!project) {
    return (
      <Shell>
        <main className="mx-auto max-w-xl px-4 py-16">
          <h1 className="text-3xl">This project is not on this device.</h1>
          <p className="mt-3 text-muted">
            Sign in so the film can be saved to your Firebase account. The
            completed example does not need an account.
          </p>
          <Link
            to="/studio/$projectId"
            params={{ projectId: DEMO_ID }}
            className="mt-6 inline-block rounded-full bg-navy px-4 py-3 text-sm text-on-navy"
          >
            Open the NomadGuard advertisement
          </Link>
        </main>
      </Shell>
    );
  }

  if (needsStrategy) {
    return (
      <Shell>
        <main className="mx-auto w-full max-w-3xl space-y-4 px-4 py-4 sm:py-6">
          <StrategyStream
            briefText={project.briefText}
            duration={project.duration}
            aspectRatio={project.aspectRatio}
            autoStart={project.status === "planning"}
            onComplete={(strategy, strategyMetrics) =>
              patch(id, {
                creativeStrategy: strategy,
                strategyMetrics,
                model: strategyMetrics.model,
                status: "planned",
                error: null,
              })
            }
            onFailed={(message) =>
              patch(id, { status: "failed", error: message })
            }
          />
        </main>
      </Shell>
    );
  }

  return (
    <Shell>
      <StudioView model={toModel(project, patch)} onRequestMediaStoryboard={requestStoryboard} />
    </Shell>
  );
}

function toModel(
  project: StudioProject,
  patch: (id: string, partial: Partial<StudioProject>) => void,
): StudioModel {
  return {
    demo: false,
    projectId: project.id,
    hasMediaStoryboard: Boolean(project.mediaStoryboard),
    hasVerifiedMedia: Boolean(project.mediaArtifacts?.final),
    name: project.name,
    briefText: project.briefText,
    strategy: project.strategy,
    creativeStrategy: project.creativeStrategy ?? null,
    strategyMetrics: project.strategyMetrics ?? null,
    storyboard: project.storyboard,
    videoUrl: project.videoUrl,
    qa: project.qa,
    status: project.status,
    error: project.error,
    providerJobId: project.providerJobId,
    onPatchStoryboard: (storyboard) => patch(project.id, { storyboard }),
    onVideo: (videoUrl, providerJobId) => {
      patch(project.id, {
        videoUrl,
        providerJobId,
        status: "ready",
        error: null,
      });
      const uid = firebaseAuth()?.currentUser?.uid;
      if (uid && videoUrl) {
        void persistVideoToFirebase(uid, project.id, videoUrl, {
          providerJobId: providerJobId ?? undefined,
          aspectRatio: project.aspectRatio,
        }).then((stored) => {
          if (stored) patch(project.id, { videoUrl: stored });
        });
      }
    },
    onStatus: (status, error, providerJobId) =>
      patch(project.id, {
        status: status as StudioProject["status"],
        error: error ?? null,
        providerJobId:
          providerJobId === undefined ? project.providerJobId : providerJobId,
      }),
    onRevise: project.creativeStrategy
      ? undefined
      : async (note) => {
          patch(project.id, { status: "planning", error: null });
          const settled = await settlePlanRequest(() =>
            planAdvertisement({
              data: {
                brief: project.briefText,
                duration: project.duration,
                aspectRatio: project.aspectRatio,
                revision: note,
              },
            }),
          );
          if (!settled.ok) {
            patch(project.id, { status: "failed", error: settled.error });
            return;
          }
          const result = settled.result;
          if (!result.ok) {
            patch(project.id, {
              status: "failed",
              error: (result as { error?: string }).error ?? "Unknown error",
            });
            return;
          }
          patch(project.id, {
            name: result.storyboard.title || project.name,
            strategy: result.strategy,
            storyboard: result.storyboard,
            videoUrl: null,
            providerJobId: null,
            qa: null,
            status: "planned",
            error: null,
            model: result.model,
          });
        },
  };
}
