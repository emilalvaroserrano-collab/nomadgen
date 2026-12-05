import { Check, Quote } from "lucide-react";
import type { StrategyAngle, StrategySelection } from "@/lib/nomadguard/creative-strategy";

export function AngleCard({
  angle,
  index,
  selected,
}: {
  angle?: StrategyAngle;
  index: number;
  selected?: boolean;
}) {
  if (!angle) {
    return (
      <article className="h-80 rounded-card border border-dashed border-line bg-paper p-4" aria-hidden="true">
        <p className="text-xs font-medium tracking-wide text-muted">Angle {index + 1}</p>
        <div className="skeleton mt-3 h-5 w-2/3" />
        <div className="skeleton mt-2 h-4 w-1/3" />
        <div className="skeleton mt-3 h-4 w-full" />
        <div className="skeleton mt-2 h-4 w-11/12" />
        <div className="skeleton mt-2 h-4 w-3/4" />
      </article>
    );
  }
  // Fixed height: the box never grows with the text — Hook/Concept/CTA
  // scroll inside the card body instead (header/title stay pinned).
  return (
    <article
      className={`flex h-80 flex-col overflow-hidden rounded-card border p-4 transition-colors ${
        selected ? "border-emerald bg-mist shadow-sm" : "border-line bg-paper"
      }`}
    >
      <header className="flex shrink-0 items-center justify-between gap-2">
        <p className="text-xs font-medium tracking-wide text-emerald">Angle {index + 1}</p>
        {selected && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald px-2 py-0.5 text-[10px] font-medium text-on-navy">
            <Check className="size-3" aria-hidden /> Selected
          </span>
        )}
      </header>
      <h3 className="mt-1 line-clamp-2 shrink-0 text-lg leading-tight text-ink">{angle.name}</h3>
      <p className="mt-1 block w-fit max-w-full shrink-0 truncate rounded-full bg-paper-deep px-2 py-0.5 text-xs text-muted">{angle.target_emotion}</p>
      <dl
        className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 text-sm leading-relaxed overscroll-contain"
        tabIndex={0}
        aria-label={`Angle ${index + 1} details`}
      >
        <div>
          <dt className="text-xs font-medium text-muted">Hook</dt>
          <dd className="text-ink">{angle.hook}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted">Concept</dt>
          <dd className="text-ink">{angle.concept}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted">Call to action</dt>
          <dd className="text-emerald">{angle.cta}</dd>
        </div>
      </dl>
    </article>
  );
}

export function StrategySelectionSummary({ selection }: { selection: StrategySelection }) {
  return (
    <section className="rounded-card border border-emerald/40 bg-mist p-4">
      <p className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-emerald">
        <Quote className="size-3.5" aria-hidden /> Recommended concept
      </p>
      <h3 className="mt-1 text-lg leading-tight text-ink">{selection.name}</h3>
      <dl className="mt-3 space-y-3 text-sm leading-relaxed">
        <div>
          <dt className="text-xs font-medium text-muted">Why this angle</dt>
          <dd className="text-ink">{selection.selection_reason}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted">Audience insight</dt>
          <dd className="text-ink">{selection.audience_insight}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted">Advertising potential</dt>
          <dd className="text-ink">{selection.why_it_may_perform_well}</dd>
        </div>
      </dl>
    </section>
  );
}
