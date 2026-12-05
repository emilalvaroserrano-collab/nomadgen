# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

---

## Project Overview

**NomadGuard Creative Studio** is a TanStack Start application that transforms marketing briefs into creative advertising content. It generates three distinct angles from a brief, selects the strongest concept, builds a shot-by-shot storyboard, creates model prompts, generates video content, and performs both technical and creative QA.

The demo at `/studio/demo-nomadguard` works out-of-the-box without API keys - all provider credentials are served as httpOnly cookies through server functions.

**Tech stack:** TanStack Start + React 19 + TypeScript + Tailwind v4 + Zustand for state. Firebase (Auth, Realtime Database, Storage) is optional for account syncing; the demo operates without sign-in.

---

## Commands

### Development

```bash
# Start dev server on 0.0.0.0:8080
npm run dev

# Start production preview on 127.0.0.1:8081
npm run preview

# Run type checking
npm run typecheck

# Build for production (includes DB migrations if DATABASE_URL is set)
npm run build

# Lint the codebase
npm run lint

# Check auth invariant between .grok/app-env.json and VITE_AUTH_ENABLED
npm run check:auth

# Run tests (strips types during execution)
npm test

# Format with Prettier (repo-wide formatting may have pre-existing diffs)
npm run format

# Test a single file explicitly (strip-types runner needs explicit extensions)
node --experimental-strip-types --test src/lib/nomadguard/jobs.test.ts
```

### Key constraints

- **ffprobe/ffmpeg** must be on PATH for QA tests (`qa.test.ts`) and server-side video composition
- The `npm run dev` command uses `scripts/with-app-env.mjs` to merge `.grok/app-env.json` (`VITE_AUTH_ENABLED`) into the runtime environment. Running `vite` directly bypasses this, causing dev/build disagreements
- Tests use relative imports with explicit `.ts` extensions; the strip-types runner cannot resolve `@/` aliases without extensions
- The preview port contract is `8081`; changing it breaks the preview URL scheme

---

## Architecture

### Domain Layers

```
┌─────────────────────────────────────────────────────────────────┐
│                           UI Layer                                 │
│   src/routes/ (TanStack Start)    src/components/               │
│   - / (brief editor)              - studio-view.tsx             │
│   - /studio/$projectId            - process-rail.tsx             │
│   - /projects                     - shell.tsx                   │
│   - /settings                    - PreviewHostBridge           │
└─────────────────────────┬────────────────────────────────────────┘
                          │
              ┌───────────┼──────────────┬──────────────────────┐
              │           │               │                      │
┌─────────────▼─┐  ┌─────▼────┐    ┌────▼──┐         ┌──────────▼────────┐
│ App Data      │  │ Auth     │    │ Account│         │ Video Provider   │
│ (Zustand)     │  │ Layer    │    │ Sync   │         │ Contract         │
│ localStorage   │  │ Firebase │    │        │         │                 │
└───────────────┘  └─────────┘    └────────┘         └───────────────────┘
          ▲                                    ▲
          │                                    │
┌─────────▼────────────────────────────────────┤
│                      Core Domain               │
│   src/lib/nomadguard/                        │
│  ┌───────────┐  ┌──────────┐                  │
│  │ strategy  │  │ jobs     │                  │
│  │ .ts       │  │ .ts      │                  │
│  └─────┬─────┘  └─────┬────┘                  │
│        │              │                       │
│  ┌─────▼──────────────▼─────┐                 │
│  │       api.ts             │                 │
│  │ (~1.2k lines)            │                 │
│  └───────────┬──────────────┘                  │
│               │                                │
│        ┌──────▼──────────┐                     │
│        │ video-provider.ts│                     │
│        │ (interface)      │                     │
│        └─────┬────────────┘                     │
│              │                                  │
└──────────────┼──────────────────────────────────┘
               │
    ┌──────────▼─────────────┐
    │   Providers            │
    │  src/lib/nomadguard/   │
    │   providers/            │
    │  ├─ dashscope.ts        │
    │  ├─ genmagic.ts         │
    │  └─ [other adapters]    │
    └────────────────────────┘
```

### Key File Structures

**Domain Core (`src/lib/nomadguard/`):**

| File | Responsibility |
|------|---------------|
| `types.ts` | Type definitions: `Brief`, `Angle`, `Strategy`, `Scene`, `Storyboard`, `CreativeQa`, `TechnicalQa` |
| `strategy.ts` | Plan normalization and prompt composition for the creative strategy gateway |
| `planning.ts` | Request timeout handling and planning state management |
| `local-planner.ts` | Offline fallback logic when network is unavailable |
| `jobs.ts` | Job state machine with retry policy, paid-generation guard, recovery logic |
| `qa.ts` | FFprobe technical QA + creative vision scoring |
| `video-provider.ts` | `VideoProvider` contract (generate, getStatus, getResult) |
| `providers/` | Real adapter implementations: DashScope, GenMagic, and others |
| `api.ts` | Server functions (~1.2k lines), model catalog, provider-key cookie helpers |
| `store.ts` | Zustand persistence (`nomadguard-studio`) with browser sync |
| `session.tsx` | Firebase account context provider |

**Routes (`src/routes/`):**

- `/`: Brief editor — stores draft in session storage until sign-in; creates project in Zustand store
- `/studio/$projectId`: Studio view for demo or live projects; plans missing strategy data
- `/projects`: List local projects and demo, sorted by creation time
- `/images`: Still generation and Firebase upload
- `/gallery`: Firebase sample videos + account-local films
- `/settings`: Provider tests and credential management
- `/login`: Email/password and Google sign-in (Firebase)

**UI Components (`src/components/`):**

- `studio-view.tsx`: Main studio shell with navigation, job status display
- `process-rail.tsx`: Visual progress bar with current stage indicators
- `shell.tsx`: Base styling tokens from `src/styles.css`
- `preview-host-bridge.tsx`: Syncs PWA metadata with Grok template

**Infrastructure:**

- `vite.config.ts`: TanStack Start + React plugins, Nitro preview config, PGLite bootstrap hook, port contracts (8080 dev, 8081 preview)
- `src/lib/auth/`: Firebase integration layer and Better Auth scaffold (separate from NomadGuard core)
- `public/demo/`: Final MP4, narration, strategy/storyboard/QA JSON, frames for QA reference

---

## Video Provider Abstraction

The workflow's seam is the `VideoProvider` interface:

```typescript
interface VideoProvider {
  generate(request: VideoRequest): Promise<VideoJob>;
  getStatus(providerJobId: string): Promise<VideoJob>;
  getResult(providerJobId: string): Promise<VideoResult>;
}
```

**Two adapters implement it today:**

1. **DashScope / QwenCloud**: Async `POST /services/aigc/video-generation/video-synthesis` + `GET /tasks/{id}`. Quota is per-model, so the adapter walks a free-first ladder falling through on 429/403 errors. Auth and malformed-request errors surface immediately.

2. **GenMagic**: Async `POST /videos` + `GET /videos/{id}` with Bearer auth, normalized string/object error payloads.

**Adding providers**: Implement the interface under `providers/`, add model metadata to `models.ts` (`VIDEO_CHOICES`), then dispatch at `api.ts`'s router branch. Older adapters (Grok Imagine, Higgsfield, MiniMax, Luma) live as server functions; migration behind the contract is workable.

Provider errors carry `status`, `code`, and `retryable` so the job layer can distinguish "fix your key" from "try once more."

---

## Creative Strategy Gateway (opencode-cli-dev)

The creative strategy path streams from a remote gateway:

```
Brief → free model catalog → session → SSE (/api/event) → streamed text
       → 3 angle cards → selected concept → validated strategy
```

**Server-side client (`src/lib/nomadguard/providers/opencode.ts`):**

- Basic auth from `OPENCODE_*` env vars
- SSE parser for NDJSON events
- Free model discovery with cooldown tracking
- Automatic failover when free models are unavailable
- Credentials stay server-only, never expose to browser

**Event streaming (`src/routes/api/strategy.ts`):**

Streams NDJSON events to browser; `src/components/strategy-stream.tsx` renders them progressively. Events include:
- `meta`: Model, provider, agent selection
- `status`: State transitions (CONNECTING, STREAMING, VALIDATING, etc.)
- `text`: Chunks of generated text
- `angle`: Extracted angle at increment completion
- `selection`: Selected concept detected in stream

**Model catalog (`GET /api/model`):**

Cached for `AI_MODEL_CACHE_TTL_SECONDS` (300s default). A model is eligible only when every pricing tier has zero input and output cost; auto-routers excluding paid models are filtered out.

The agent is `nomadguard-strategy`; its system prompt is installed on the gateway, so the app sends only the brief.

---

## Job Lifecycle and Reliability

States in order:

```
CREATED → VALIDATING → PLANNING → SELECTING_CONCEPT → STORYBOARDING
         → GENERATING_REFERENCES → AWAITING_APPROVAL → GENERATING_VIDEO
         → GENERATING_AUDIO → COMPOSING → TECHNICAL_QA → CREATIVE_QA
         → FINALIZED
```

**Reliability guarantees:**

- **Useful failures**: Every stage reports stage name, attempt count, provider, model, human-readable message
- **Bounded retries**: Transient errors (network/5xx) retry once with backoff; 429 respects `retryAfterMs`; 401/403/400/402 stop immediately
- **No double billing**: A submitted provider job id is persisted, so retrying doesn't submit a second paid generation
- **Incomplete jobs**: A persisted `providerJobId` can be polled again after refresh/restart; UI resumes polling instead of restarting
- **Provider recovery**: `getStatus()` is safe to call repeatedly; returns normalized state (queued/processing/completed/failed) plus output URL

The lifecycle itself is covered by `src/lib/nomadguard/jobs.test.ts`.

---

## Video QA

**Technical QA** runs `ffprobe` against the delivered file and records:
- File existence and decodability
- Duration, resolution, aspect ratio
- Codecs (video/audio)
- Frame rate, pixel format
- File size, faststart flag
- Whether upscaled from source

The submission's report is in `public/demo/qa-report.json`.

**Creative QA** samples six frames (including end card) and asks a vision model to score:
- Realism, visual consistency, brief adherence
- Hook strength, advertising quality, CTA readability
- Issues found and recommendations; not just a number

The current demo scores **8.2/10** and passes. QA is deliberately lightweight: temporal consistency is inferred from sampled frames, audio measured separately.

---

## Important Design Decisions

1. **One coherent brand**: NomadGuard (fictional travel protection) gives the ad concrete product, audience, CTA. Insight: travel anxiety starts before the trip; sell calm confidence, not insurance features.

2. **Hook first**: Opening shot puts traveler and suitcase in frame immediately; phone-check beat lands at ~2s inside critical 2-3 second window.

3. **Continuity lock**: Character registry and continuity rules injected into every scene prompt for hair, coat, suitcase, airport stability.

4. **Provider-agnostic core**: Planning, storyboarding, QA, UI never import vendor SDKs. Only adapters know provider URLs and payloads.

5. **Real media, not mock output**: Submitted MP4 is actual generated/composed file; tests decode with ffmpeg rather than trusting metadata.

6. **Demo mode**: Finished run checked-in so reviewers can inspect strategy/storyboard/QA/video without provider credits.

---

## Trade-offs

- **Image-to-video from generated master still + FFmpeg end card**, not single 12-second text-to-video take. Affordable models cap at 5-10s; source clip upscaled 704×1280 to 1080×1920, not native 1080p.
- **Client-driven orchestration**: Job state in browser, advanced by server-function polling. Simple and transparent but not durable server queue; closing tab pauses run. Persisted provider job id makes recovery possible.
- **Two provider classes, several legacy adapters**: Contract is proven but migration incomplete. Reviewer will see both patterns.
- **Creative QA is sampled**: Six frames catch obvious drift; cannot catch two-frame glitch or bad cut.
- **Auth optional and inherited**: Firebase adds account features but challenge path avoids requiring sign-in. No automatic regeneration loop exists despite state/retry machinery.

---

## Intentionally Not Implemented

- Server-side job queue, workers, webhooks, cron-based recovery
- Multi-scene generation and stitching in-product (demo composes offline with FFmpeg)
- Subtitle burn-in, loudness normalization, music licensing
- Billing, team collaboration, approval workflows, analytics
- Frame-by-frame temporal QA or audio-quality scoring
- Native 1080×1920 generation for every model
- Automatic publishing to Instagram/TikTok

---

## Common Patterns

### Server-only guards

Files in `src/lib/auth/`, `src/lib/app-data/`, `src/lib/multiplayer/`, `server/middleware/`, `public/__grok/`, and `scripts/grok-pwa-*` are the Grok App Builder template. Keep `<PreviewHostBridge />` in `src/routes/__root.tsx` and `grokPwaPlugin()` in `vite.config.ts`. Never add `src/routes/auth/popup.tsx`; the vite config already serves `/auth/popup` in dev.

- `assertAppDataServerOnly(filename)` ensures server-only files are only imported server-side
- Ports are contract in `vite.config.ts`: dev `8080`, preview `8081`, both `strictPort: true`

### Route structure

Route names are file-based under `src/routes/`. Never edit `src/routeTree.gen.ts`; it's generated by TanStack router plugin. The app's routes follow TanStack conventions but maintain the Grok template PWA infrastructure through the bridge components.

### Persistence strategy

- **Dev**: Zustand in browser localStorage with browser sync via Firebase
- **Production**: Firebase Realtime Database syncs when user is signed in; projects stored at `users/{uid}/projects/{projectId}`
- **Fallback**: PGLite (`@electric-sql/pglite`) on import if `DATABASE_URL` is set; schema applied automatically by `scripts/migrate.mjs`

### Authentication model

Firebase web config lives in `src/lib/firebase.ts` (public, not secret). Realtime Database and Storage rules in `database.rules.json` and `storage.rules`. Example rule intent:

```typescript
allow read, write: if request.auth != null
                    && request.auth.uid == uid;
```

Firebase failures are surfaced through permission messages. Unsigned projects remain in browser persistence; not silently copied to account.

---

## Provider Environment Variables

Server secrets must never be `VITE_`-prefixed:

| Variable | Used for |
|----------|----------|
| `XAI_API_KEY` | Grok 4.5 planning + Imagine image/video/voice |
| `GENMAGIC_API_KEY` | GenMagic text/image-to-video (Veo, Seedance, Gemini Omni) |
| `DASHSCOPE_API_KEY` | DashScope / QwenCloud text-to-video with free-quota fallback |
| `HF_API_KEY` | Higgsfield Kling / Seedance |
| `GEMINI_API_KEY` | Gemini planner / Veo fallback |
| `CARTESIA_API_KEY` | Cartesia voice previews |
| `MINIMAX_API_KEY`, `LUMA_API_KEY` | Additional adapters |

Provider keys are set as httpOnly cookies by server functions; environment variables only a fallback. Never send a key to client or name it `VITE_*`.

---

## Testing Strategy

Tests use `node --experimental-strip-types --test` over explicit file list in `package.json`. A new `*.test.ts` runs until added to that list. Single-file test:

```bash
node --experimental-strip-types --test src/lib/nomadguard/jobs.test.ts
```

**Challenge-focused tests:**

| Test | Protects |
|------|----------|
| `src/lib/nomadguard/providers/providers.test.ts` | Provider contract: quota fallback, auth fail-fast, status normalization, incomplete/failed gating, per-model envelopes |
| `src/lib/nomadguard/providers/opencode.test.ts` | OpenCode SSE chunking, free-model filtering, auto-model order, credential redaction, angle extraction, strategy schema |
| `src/lib/nomadguard/jobs.test.ts` | State transitions, persisted provider job id, retry policy auth vs transient errors |
| `src/lib/nomadguard/qa.test.ts` | Real ffmpeg-generated test files + checked-in MP4 |
| `src/lib/nomadguard/strategy.test.ts` | Three angles, selected concept, 12s storyboard, fenced-JSON repair, duration validation, character-lock consistency |

---

## Development Workflow

### Starting development

1. Ensure Node.js 22+ and ffmpeg/ffprobe on PATH
2. Install dependencies: `npm install`
3. Start dev server: `npm run dev`
4. Verify port 8080 is listening; open the printed URL

### Debugging provider errors

Check server function logs for error codes and retryable flags. The provider layer surfaces these as cookies, which are visible in DevTools → Application → Cookies. Authentication errors require credential fix first; transient errors can be retried.

### Adding a new provider

1. Implement the `VideoProvider` interface in `providers/<provider>.ts`
2. Add model metadata to `src/lib/nomadguard/models.ts` (`VIDEO_CHOICES`)
3. Dispatch branch at `api.ts` router
4. Test with test provider credentials or mock server functions

### QA workflow

1. Generate a candidate video file
2. Run `ffprobe -i <file>.mp4` to extract technical metadata
3. Compare against expected resolution, codec, frame rate
4. Sample frames for creative QA if vision model available

---

## CI/CD & Deployment

- Deploy target is Vercel (Nitro `vercel` preset)
- Avoid runtime filesystem writes outside temp dir, import-time Node APIs, hard-coded hosts/ports/secrets
- Build includes migrations only when `DATABASE_URL` is set; otherwise PGLite fallback at dev startup

---

## Common Pitfalls

- **Port mismatch**: Remember the contract ports are 8080 dev / 8081 preview. Changing either breaks URL schemes and deployment paths.
- **TypeScript errors**: Some lints fail on pre-existing empty/no-empty errors in `client.server.ts` (template code). These aren't your change; focus on TypeScript type mismatches.
- **SSE stream fails**: Check that `opencode-cli-dev` agent is registered and its system prompt is installed. Send only the brief, not instructions twice.
- **Video polling stuck**: Ensure `providerJobId` was persisted before tab close. Resume with same ID; UI will re-poll instead of starting over.

---

## Files You Must Know

| File | Why you must know it |
|------|---------------------|
| `vite.config.ts` | Port contracts, plugins, PGLite bootstrap, Grok PWA handling |
| `src/lib/nomadguard/types.ts` | Type definitions for all domain entities; schema for API responses |
| `src/lib/nomadguard/jobs.ts` | State machine transitions and retry logic |
| `src/lib/nomadguard/qa.ts` | Technical and creative QA implementation using ffprobe and vision models |
| `src/lib/nomadguard/providers/opencode.ts` | Strategy gateway client, SSE parser, free-model fallback |
| `src/lib/nomadguard/api.ts` | Main dispatch surface; all provider server functions |
| `src/lib/nomadguard/video-provider.ts` | Contract for new adapters to implement |
| `public/demo/` | Final ad and QA artifacts; reviewers inspect this without credits |
| `AGENTS.md` | Command contracts, dev setup requirements, lint/test notes |

---

## AI Usage Documentation

See `AI_USAGE.md` for tools used, what was AI-generated, a rejected AI decision, and an AI-introduced bug caught and fixed. This document serves as the submission deliverable for the challenge.
