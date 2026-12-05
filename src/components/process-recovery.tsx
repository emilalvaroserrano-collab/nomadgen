import { Play, RotateCcw } from "lucide-react";

/**
 * Shown where a generation process stopped or failed.
 *
 * "Continue Process" resumes at the stage that stopped, reusing everything
 * already completed (persisted provider job ids, generated artifacts) so no
 * finished work — or paid generation — is repeated. "Restart Process" clears
 * the failed phase's outputs and starts that phase again from its first stage.
 */
export function ProcessRecovery({
  stage,
  onContinue,
  onRestart,
  busy = false,
}: {
  stage?: string | null;
  onContinue: () => void;
  onRestart: () => void;
  busy?: boolean;
}) {
  return (
    <div
      className="rounded-card border border-danger/30 bg-mist p-4"
      role="alert"
    >
      <p className="text-sm font-medium text-ink">
        Process stopped{stage ? ` at ${stage}` : ""}
      </p>
      <p className="mt-1 text-sm text-muted">
        Continue picks up at the stage that stopped and keeps everything
        already generated. Restart clears this phase and starts it again.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onContinue}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-full bg-navy px-4 py-2 text-sm text-on-navy disabled:opacity-60"
        >
          <Play className="size-3.5" aria-hidden /> Continue Process
        </button>
        <button
          type="button"
          onClick={onRestart}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-4 py-2 text-sm text-ink disabled:opacity-60"
        >
          <RotateCcw className="size-3.5" aria-hidden /> Restart Process
        </button>
      </div>
    </div>
  );
}
