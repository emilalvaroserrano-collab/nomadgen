# Benchmarks — NomadGen local Mac pipeline

Measured on the shared MacBook media server (`mac-videogen-dev`, models
`flux2-klein-4b-mflux-q8` + `ltx-2.5-q4`) through the app's own
`/api/media/runs` pipeline, 2026-12-05. No simulated timings.

Board: default 16s timeline = five independent 3s scenes + 1s end card,
one board character (`char_01`) registered on every scene, LTX per scene.

## Measured stages

| Stage | Model | Run wall time | Job elapsed | Result |
| --- | --- | --- | --- | --- |
| Master reference image (`image`) | flux2-klein-4b-mflux-q8 | 24s | 18.9s | complete, 768×1344 |
| Scene 1 reference (`reference_scene_01`) | flux2-klein-4b-mflux-q8 | 21s | 18.0s | complete, 768×1344 |
| Scene 1 video, attempt 1 (`scene_01`) | ltx-2.5-q4 | 234s | — | **failed**: `ltx-2-mlx exited with code 1` |
| Scene 1 video, attempt 2 (`scene_01`, resumed with preserved references) | ltx-2.5-q4 | 201s | 194.6s | clip generated and held for review — visual QA unavailable (see Blockers) |

Mac resources during the run: 17.3% memory free before scene generation,
48.1% free after the failed attempt (worker exit reclaims MLX memory;
no permanent allocation). GPU queue stayed at the configured single worker.

## Generated clip actually inspected (scene_01, attempt 2)

Downloaded through the pipeline asset endpoint and probed with ffprobe:

- H.264, **1080×1920, 30fps, exactly 3.000s**, 1,233,263 bytes, no audio stream.
- Source material was 4.42s, trimmed by the `trim` portrait preset to the
  storyboard's 3s (no slow-motion stretch).
- Technical QA recorded on the artifact: duration/resolution/fps match,
  black frames 0s, frozen frames 0s, no technical failures.
- First frame visually inspected: a traveler with a rolling suitcase in a
  bright station, coherent anatomy at frame level. **Character drift
  noted**: the clip shows a male traveler, while the registry character is
  "Mara" (Filipino woman, low bun, sand coat). Automated visual QA would
  normally reject this; it could not run (below), so it is recorded here
  for human review instead of being marked passed.

## Blockers (measured, not assumed)

- **Visual QA credits exhausted**: the Grok vision QA call returned that
  the xAI team has used all available credits / reached its spending
  limit. The pipeline correctly held the clip for human review
  (`qa.passed=false`, issues: "Automated visual QA is unavailable")
  instead of fabricating a pass — but autonomous approve/regenerate
  cannot complete until credits are restored or a local vision model is
  configured. Scenes 2–5 and the final compose were therefore not run.
- **Hailuo H3 unavailable**: Phosphene is configured
  (`PHOSPHENE_API_BASE_URL`) but not reachable at its loopback port
  (`/api/media/info` reports `available=false`, "not reachable").
  H3-vs-LTX identical-input benchmarking is blocked until Phosphene is
  running; LTX/FLUX generation is unaffected by design.
- **LTX engine crash (attempt 1)**: `ltx-2-mlx` exited code 1 after 234s
  with no job-level detail beyond the runtime error. The resume path
  (Continue Process) regenerated the same scene successfully on retry
  with references preserved.

## Not yet measured

- Full 16s final composition (blocked on visual QA credits above).
- Hailuo H3 inference time/memory/quality on identical inputs (blocked
  on Phosphene availability above).
