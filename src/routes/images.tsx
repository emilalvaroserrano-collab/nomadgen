import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Shell } from "@/components/shell";
import { saveImage, uploadGeneratedImage, watchImages, type SavedImage } from "@/lib/firebase";
import { generateStill } from "@/lib/nomadguard/api";
import { IMAGE_MODEL } from "@/lib/nomadguard/media-storyboard";
import { useAccount } from "@/lib/nomadguard/session";

export const Route = createFileRoute("/images")({ component: ImagesPage });

const RATIOS = ["9:16", "1:1", "16:9"] as const;

type Shot = SavedImage;

function ImagesPage() {
  const { user } = useAccount();
  const [prompt, setPrompt] = useState("");
  const [aspect, setAspect] = useState<(typeof RATIOS)[number]>("9:16");

  // Precreated image generation prompts
  const IMAGE_PROMPTS = [
    {
      id: "traveler",
      label: "Traveler at airport",
      prompt:
        "A Filipino traveler in a sand coat, bright airport, medium close-up, natural light.",
    },
    {
      id: "portrait",
      label: "Portrait shot",
      prompt:
        "A close-up portrait of a confident woman, soft studio lighting, 85mm lens, shallow depth of field.",
    },
    {
      id: "landscape",
      label: "Landscape view",
      prompt:
        "Wide landscape of mountains at sunrise, golden hour, dramatic sky, ultra wide angle.",
    },
    {
      id: "cyber",
      label: "Cyberpunk city",
      prompt:
        "Neon-lit cyberpunk city street at night, rain-slicked streets, reflections, futuristic vehicles.",
    },
  ];  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const previewRef = useRef<HTMLElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!user) {
      setShots([]);
      return;
    }
    return watchImages(user.uid, setShots);
  }, [user]);

  async function generate() {
    const text = prompt.trim();
    if (text.length < 8) {
      setError("Describe the image in a little more detail.");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await generateStill({ data: { prompt: text, aspectRatio: aspect } }).catch((cause: unknown) => ({
      ok: false as const,
      error: cause instanceof Error ? cause.message : "The Mac image request failed.",
    }));
    if (!result.ok) {
      setBusy(false);
      setError(result.error);
      return;
    }
    const shot: Shot = {
      id: result.jobId,
      prompt: text,
      url: result.url,
      aspectRatio: aspect,
      createdAt: new Date().toISOString(),
    };
    setShots((current) => [shot, ...current.filter((item) => item.id !== shot.id)].slice(0, 24));
    if (user) {
      try {
        const response = await fetch(result.url);
        if (response.ok) {
          const blob = await response.blob();
          shot.url = await uploadGeneratedImage(user.uid, shot.id, blob, blob.type || "image/jpeg");
        }
      } catch {
        shot.url = result.url;
      }
      try {
        await saveImage(user.uid, shot);
      } catch (saveError) {
        setError(saveError instanceof Error ? saveError.message : "The image was made, but Firebase did not keep it.");
      }
    } else {
      setError("Sign in to keep this image on your account.");
    }
    setBusy(false);
    // The new image lands as the first small card; it is highlighted only
    // when the user selects it (no auto-select on generation).
    gridRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const selected = shots.find((shot) => shot.id === selectedId) ?? null;

  function selectShot(id: string) {
    setSelectedId(id);
    // The preview renders only once a card is selected, so scroll next frame.
    window.setTimeout(
      () =>
        previewRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        }),
      60,
    );
  }

  return (
    <Shell>
      <main className="mx-auto flex max-w-3xl flex-col px-4 py-6 sm:py-10">
        <h1 className="mt-2 text-3xl text-ink sm:text-4xl">Image</h1>
        <p className="mt-2 max-w-xl text-sm text-muted sm:text-base">
          Generate a still on the Mac with {IMAGE_MODEL}. Signed-in images are saved to your Firebase account.
        </p>

        <form
          className="mt-6 rounded-card border border-line bg-mist p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void generate();
          }}
        >
          <label className="sr-only" htmlFor="image-prompt">
            Describe the image
          </label>
          <textarea
            id="image-prompt"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="A Filipino traveler in a sand coat, bright airport, medium close-up, natural light."
            className="min-h-32 w-full resize-none bg-transparent px-2 py-2 text-base outline-none"
          />
          <div className="mb-3 grid grid-cols-4 gap-1.5">
            {IMAGE_PROMPTS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPrompt(p.prompt)}
                className={`rounded-full border px-3 py-1.5 text-sm text-ink ${prompt === p.prompt ? "bg-emerald text-on-emerald" : "border-line"}`}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPrompt("")}
              className="rounded-full border px-3 py-1.5 text-sm text-muted"
            >
              Clear
            </button>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {RATIOS.map((ratio) => (
              <button
                key={ratio}
                type="button"
                onClick={() => setAspect(ratio)}
                className={`min-h-11 rounded-full border text-sm ${aspect === ratio ? "border-emerald bg-paper text-ink" : "border-line text-muted"}`}
              >
                {ratio}
              </button>
            ))}
          </div>
          {error && (
            <p className="mt-3 text-sm text-danger" role="alert">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy} className="mt-3 min-h-11 w-full rounded-full bg-navy text-sm text-on-navy disabled:opacity-60">
            {busy ? "Thinking..." : "Generate image"}
          </button>
        </form>

        {selected && (
          <figure ref={previewRef} className="mt-6 scroll-mt-20">
            <img
              src={selected.url}
              alt={selected.prompt}
              loading="lazy"
              className={`mx-auto w-full rounded-card border border-line object-cover ${selected.aspectRatio === "16:9" ? "max-w-3xl" : selected.aspectRatio === "1:1" ? "max-w-md" : "max-w-sm"}`}
            />
            <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
              <span className="min-w-0">
                <span className="block truncate text-ink">{selected.prompt}</span>
                <span className="text-xs">
                  {selected.aspectRatio} ·{" "}
                  {new Date(selected.createdAt).toLocaleDateString()}
                </span>
              </span>
              <a href={selected.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center rounded-full bg-navy px-4 py-2 text-on-navy">
                Open image
              </a>
            </figcaption>
          </figure>
        )}

        <div ref={gridRef} className="mt-6 scroll-mt-20 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-medium text-ink">Generated images</h2>
            {shots.length > 0 && (
              <span className="text-xs tabular-nums text-muted">{shots.length}</span>
            )}
          </div>

          {busy && shots.length === 0 ? (
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4" aria-hidden="true">
              {Array.from({ length: 8 }).map((_, index) => (
                <div key={index} className="skeleton aspect-[4/5] w-full" />
              ))}
            </div>
          ) : shots.length === 0 ? (
            <p className="rounded-card border border-line bg-mist p-4 text-sm text-muted">
              No images yet. Generate one above and it will appear here as a
              small card — select it to preview.
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {shots.map((shot) => {
                const isSelected = shot.id === selectedId;
                return (
                  <button
                    key={shot.id}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={shot.prompt}
                    onClick={() => selectShot(shot.id)}
                    className={`group relative overflow-hidden rounded-card border bg-mist text-left transition-all duration-200 hover:shadow-md active:scale-[0.99] ${
                      isSelected
                        ? "border-emerald shadow-sm ring-1 ring-emerald/30"
                        : "border-line"
                    }`}
                  >
                    <img
                      src={shot.url}
                      alt=""
                      loading="lazy"
                      className="aspect-[4/5] w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                    />
                    {isSelected && (
                      <span
                        aria-hidden="true"
                        className="absolute right-2 top-2 flex size-6 items-center justify-center rounded-full bg-emerald text-on-navy"
                      >
                        <Check className="size-3.5" />
                      </span>
                    )}
                    <span className="block px-2.5 py-2">
                      <span className="block truncate text-[11px] leading-tight text-muted">
                        {shot.prompt}
                      </span>
                      <span className="mt-0.5 block text-[10px] text-muted">
                        {shot.aspectRatio}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </main>
    </Shell>
  );
}
