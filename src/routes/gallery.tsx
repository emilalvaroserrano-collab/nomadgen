import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { Shell } from "@/components/shell";

import { useStudio } from "@/lib/nomadguard/store";
import { DEMO_ID } from "@/lib/nomadguard/types";

export const Route = createFileRoute("/gallery")({ component: GalleryPage });

const SAMPLES = [
  {
    id: "emotional-baggage",
    title: "Emotional Baggage",
    note: "Generated sample",
    poster: "/samples/emotional-baggage.jpg",
  },
  {
    id: "youre-protected",
    title: "You're Protected",
    note: "Generated sample",
    poster: "/samples/youre-protected.jpg",
  },
] as const;

const COMPLETED_EXAMPLES = [
  {
    id: "calm-chaos",
    title: "Calm in the Chaos",
    note: "Completed example",
    src: "https://firebasestorage.googleapis.com/v0/b/beatrice-os.firebasestorage.app/o/videos%2FNomadGuard%20%E2%80%94%20Calm%20in%20the%20Chaos.mp4?alt=media&token=c0730297-4168-4ed1-b2e0-4cfe781f23d3",
  },
  {
    id: "domino-effect",
    title: "The Domino Effect",
    note: "Completed example",
    src: "https://firebasestorage.googleapis.com/v0/b/beatrice-os.firebasestorage.app/o/videos%2FNomadGuard_%20The%20Domino%20Effect.mp4?alt=media&token=fcbbeb26-b853-4867-9239-311a0b13a3ff",
  },
  {
    id: "unexpected-vacation",
    title: "The Unexpected Vacation",
    note: "Completed example",
    src: "https://firebasestorage.googleapis.com/v0/b/beatrice-os.firebasestorage.app/o/videos%2FThe%20Unexpected%20Vacation.mp4?alt=media&token=79de19ca-be11-4b53-a027-7e61b8e680a7",
  },
  {
    id: "emotional-baggage-final",
    title: "Emotional Baggage",
    note: "Completed example",
    src: "https://firebasestorage.googleapis.com/v0/b/beatrice-os.firebasestorage.app/o/videos%2FNomadGuard%20%E2%80%94%20Emotional%20Baggage.mp4?alt=media&token=0840154d-2933-4f0c-8b27-814b44a29619",
  },
  {
    id: "grok-spot",
    title: "Travel Calm Spot",
    note: "Completed example (Grok)",
    src: "https://firebasestorage.googleapis.com/v0/b/beatrice-os.firebasestorage.app/o/videos%2Fgrok-video-47181bb3-738c-4c3b-9cca-d4862cccbfd4.mp4?alt=media&token=7cffa710-9156-4037-b2d9-ffacb19699b7",
  },
  {
    id: "same-flight-different-experience",
    title: "Same Flight, Different Experience",
    note: "Completed example",
    src: "https://firebasestorage.googleapis.com/v0/b/beatrice-os.firebasestorage.app/o/videos%2FSame%20Flight%2C%20Different%20Experience.mp4?alt=media&token=15d000a5-4540-42ba-afa8-e574664efc12",
  },
] as const;

const cardClass = (selected: boolean) =>
  `group relative overflow-hidden rounded-card border bg-mist text-left transition-all duration-200 hover:shadow-md active:scale-[0.99] ${
    selected
      ? "border-emerald shadow-sm ring-1 ring-emerald/30"
      : "border-line"
  }`;

const thumbClass =
  "aspect-[4/5] w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]";

function PlayBadge() {
  return (
    <span
      aria-hidden="true"
      className="absolute left-2 top-2 flex size-8 items-center justify-center rounded-full bg-navy/80 text-on-navy"
    >
      <Play className="size-3.5" />
    </span>
  );
}

function SectionHeading({ title, count }: { title: string; count?: number }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-medium text-ink">{title}</h2>
      {count !== undefined && (
        <span className="text-xs tabular-nums text-muted">{count}</span>
      )}
    </div>
  );
}

function GalleryPage() {
  const projects = useStudio((state) => state.projects);
  const [ready, setReady] = useState(false);
  const featuredRef = useRef<HTMLElement | null>(null);

  const [activeId, setActiveId] = useState<(typeof SAMPLES)[number]["id"]>("emotional-baggage");
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  useEffect(() => {
    void useStudio.persist.rehydrate();
    setReady(true);
  }, []);

  const active = SAMPLES.find((sample) => sample.id === activeId) ?? SAMPLES[0];
  const activeVideo = COMPLETED_EXAMPLES.find((ex) => ex.id === activeVideoId) ?? null;
  const films = Object.values(projects).filter((project) => project.videoUrl);

  function selectSample(id: (typeof SAMPLES)[number]["id"]) {
    setActiveId(id);
    featuredRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <Shell>
      <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 sm:py-10">
        <div>
          <h1 className="text-3xl text-ink sm:text-4xl">Gallery</h1>
          <p className="mt-2 max-w-xl text-sm text-muted sm:text-base">
            Generated samples and completed NomadGuard examples.
          </p>
        </div>

        <section
          ref={featuredRef}
          aria-label="Featured sample"
          className="scroll-mt-20 rounded-card border border-line bg-mist p-4"
        >
          <img key={active.id} src={active.poster} alt={active.title} className="reel-frame mx-auto object-cover" />
          <div className="mx-auto mt-3 flex max-w-sm items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium tracking-wide text-emerald">Generated sample</p>
              <p className="font-medium text-ink">{active.title}</p>
            </div>
          </div>
        </section>

        {activeVideo && (
          <section
            aria-label="Now playing"
            className="rounded-card border border-line bg-mist p-4"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-medium tracking-wide text-emerald">{activeVideo.note}</p>
                <p className="font-medium text-ink">{activeVideo.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setActiveVideoId(null)}
                className="min-h-10 rounded-full border border-line bg-paper px-4 py-2 text-sm text-muted transition-colors hover:text-ink"
              >
                Close
              </button>
            </div>
            <video key={activeVideo.id} src={activeVideo.src} controls playsInline className="reel-frame mx-auto object-contain" />
          </section>
        )}

        <section className="space-y-4">
          <SectionHeading title="Completed examples" count={COMPLETED_EXAMPLES.length} />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {COMPLETED_EXAMPLES.map((example) => (
              <button
                key={example.id}
                type="button"
                aria-pressed={activeVideoId === example.id}
                onClick={() => setActiveVideoId(example.id)}
                className={cardClass(activeVideoId === example.id)}
              >
                <video src={example.src} muted playsInline preload="metadata" className={thumbClass} />
                <PlayBadge />
                <span className="block px-3 py-2.5">
                  <span className="block text-xs font-medium tracking-wide text-emerald">{example.note}</span>
                  <span className="block truncate font-medium text-ink">{example.title}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="space-y-4">
          <SectionHeading
            title="Your films & demos"
            count={SAMPLES.length + 1 + (ready ? films.length : 0)}
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {SAMPLES.map((sample) => (
              <button
                key={sample.id}
                type="button"
                aria-pressed={activeId === sample.id}
                onClick={() => selectSample(sample.id)}
                className={cardClass(activeId === sample.id)}
              >
                <img src={sample.poster} alt="" loading="lazy" className={thumbClass} />
                <span className="block px-3 py-2.5">
                  <span className="block text-xs font-medium tracking-wide text-emerald">{sample.note}</span>
                  <span className="block truncate font-medium text-ink">{sample.title}</span>
                </span>
              </button>
            ))}
            <Link
              to="/studio/$projectId"
              params={{ projectId: DEMO_ID }}
              className="group relative overflow-hidden rounded-card border border-line bg-mist transition-all duration-200 hover:shadow-md active:scale-[0.99]"
            >
              <img src="/demo/thumbnail.jpg" alt="NomadGuard advertisement end card" loading="lazy" className={thumbClass} />
              <PlayBadge />
              <span className="block px-3 py-2.5">
                <span className="block text-xs font-medium tracking-wide text-emerald">Demo</span>
                <span className="block truncate font-medium text-ink">Travel with confidence</span>
              </span>
            </Link>
            {ready &&
              films.map((project) => (
                <Link
                  key={project.id}
                  to="/studio/$projectId"
                  params={{ projectId: project.id }}
                  className="group relative overflow-hidden rounded-card border border-line bg-mist transition-all duration-200 hover:shadow-md active:scale-[0.99]"
                >
                  <video src={project.videoUrl ?? undefined} muted playsInline preload="metadata" className={thumbClass} />
                  <PlayBadge />
                  <span className="block truncate px-3 py-2.5 font-medium text-ink">{project.name}</span>
                </Link>
              ))}
          </div>
        </section>
      </main>
    </Shell>
  );
}
