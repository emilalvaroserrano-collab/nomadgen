# Remote AI Inference — setup & audit

Goal: production NomadGen on Vercel generates with the MacBook-hosted models
(FLUX image, LTX video, Hailuo H3 via Phosphene) over a permanent HTTPS
tunnel — never `localhost` in production.

## Current state (2026-12-05, interim quick tunnel)

- **Tunnel**: launchd service `com.abitech.tunnel-media` runs
  `cloudflared tunnel --url http://127.0.0.1:7865` (KeepAlive, logs
  `/tmp/cf-media.log`). Current hostname:
  `apartments-attorney-participants-instead.trycloudflare.com`
  (verified: `/health` 200 and authenticated `/v1/models` over HTTPS).
  ⚠️ Quick-tunnel hostnames change when the tunnel restarts — if it does,
  update `MEDIA_API_BASE_URL` in Vercel (below) and redeploy. The permanent
  named tunnel (blockers below) removes this caveat.
- **Vercel env** (`nomadgen`, team `emilalvaroserrano-4332s-projects`):
  production + preview set to the tunnel hostname with
  `MEDIA_API_TOKEN` (secret), `IMAGE_PROVIDER=local_mlx`,
  `IMAGE_DEFAULT_MODEL=flux2-klein-4b-mflux-q8`, `VIDEO_PROVIDER=local_mlx`,
  `VIDEO_DEFAULT_MODEL=ltx-2.5-q4`, `MEDIA_STREAMING_ENABLED=true`,
  `MEDIA_PORTRAIT_PRESET=trim`. `PHOSPHENE_API_BASE_URL` intentionally not
  set remotely (H3 stays loopback-only until Phosphene is tunneled).
- **Deployed verification**: `https://nomadgen.vercel.app` serves the
  current code; unauthenticated `/api/media/info` returns the actionable
  401 gate (not the old loopback 403), and `/api/media/session` rejects
  garbage tokens with 401. A signed-in browser session is required for
  end-to-end generation from the deployed site.
- **Token hygiene**: the Mac API token was shared in chat during setup —
  rotate it (Mac API + local `.env` + Vercel env) after this interim setup.

## Audit findings (2026-12-05)

| Service | Where it runs | Reachable remotely? |
| --- | --- | --- |
| Mac media API (FLUX + LTX) | `127.0.0.1:7865` (uvicorn, bearer token) | No — loopback only |
| OpenCode gateway | `https://35-254-154-83.sslip.io` (`OPENCODE_BASE_URL`), 200 OK | **Yes** — already an HTTPS hostname |
| OpenCode local serve | `127.0.0.1:<ephemeral>` (`opencode serve --service`) | No (dev only) |
| Phosphene (Hailuo H3) | loopback, dynamic port | No — not running at audit time |
| Existing tunnels | `cloudflared tunnel --url` quick tunnels for 127.0.0.1:5086/5087 (launchd `com.abitech.tunnel-*`) | Ephemeral `trycloudflare.com` names — not permanent, wrong ports |

Blockers for finishing P0.2/P0.3 from an agent shell (need the account owner):

1. **`abitech.site` DNS is on dns-parking.com, not Cloudflare.** A named
   Cloudflare Tunnel hostname requires the zone on Cloudflare. Options:
   move the zone to Cloudflare (nameserver change at the registrar), or use
   a domain already on Cloudflare.
2. **No Cloudflare credentials on this Mac** (`~/.cloudflared/cert.pem`
   absent; `cloudflared tunnel list` fails). Run `cloudflared tunnel login`
   interactively once, or provide a tunnel token for a remotely-managed
   tunnel created in the dashboard.
3. **Vercel scope not selected**: `vercel whoami` works
   (`emilalvaroserrano-4332`) but no default team; choose the team
   (e.g. `master-mts`) and link the project before `vercel env add`.

## What the code already supports (no tunnel needed to merge)

- `MEDIA_API_BASE_URL` is the single env contract. In production
  (`VERCEL_ENV=production|preview`) `mediaConfig()` **rejects loopback and
  non-HTTPS** values with an actionable 503 — localhost can never be a
  silent production fallback. Local dev keeps `http://127.0.0.1:7865`.
- Cloudflare Access service tokens: when `CF_ACCESS_CLIENT_ID` +
  `CF_ACCESS_CLIENT_SECRET` are set (server env only), Mac media,
  Phosphene, and OpenCode-gateway requests automatically carry
  `CF-Access-Client-Id/Secret` headers — in production the tunnel Access
  policy rejects requests without them.
- Browser → app authorization (`authorizeMediaRequest`): loopback dev is
  unchanged; any deployed origin must present a verified Firebase ID token
  (Bearer header, or the HttpOnly `nomad_media_session` cookie minted by
  `POST /api/media/session` from the signed-in user's token — the cookie is
  what lets SSE `EventSource` and server-function RPCs work remotely).
  Signed-out remote media calls get an actionable 401. Cross-site origins
  are always rejected.
- Jobs are already persistent and reconnectable: runs execute server-side,
  return ids immediately, SSE streams with polling fallback, artifacts and
  logs persist in the client store, and Continue/Restart resumes from
  checkpoints without duplicating paid submissions.
- Assets: generated media is served through proof-signed
  `/api/media/asset/...` URLs proxied by the app server, so remote users
  preview/download through the tunnel + app auth, not Mac filesystem paths.

## One-time tunnel setup (after blockers 1–2)

```bash
# 1. Zone on Cloudflare + login (once)
cloudflared tunnel login

# 2. Named tunnel for the Mac media API (port verified: 7865)
cloudflared tunnel create nomadgen-mac
cloudflared tunnel route dns nomadgen-mac inference.<your-domain>

# 3. Config (~/.cloudflared/config.yml)
# tunnel: <uuid>
# credentials-file: ~/.cloudflared/<uuid>.json
# ingress:
#   - hostname: inference.<your-domain>
#     service: http://127.0.0.1:7865
#   - service: http_status:404

# 4. Cloudflare Access: create a self-hosted app for
#    inference.<your-domain> allowing only the service token below.

# 5. launchd (survives reboot/auto-reconnect):
cloudflared service install

# 6. Vercel env (production + preview; pick the team scope first)
vercel env add MEDIA_API_BASE_URL production --value https://inference.<your-domain>
vercel env add MEDIA_API_TOKEN production   --value <same token as local .env>
vercel env add CF_ACCESS_CLIENT_ID production --value <service-token-id>
vercel env add CF_ACCESS_CLIENT_SECRET production --value <service-token-secret>
# OPENCODE_BASE_URL already points at an HTTPS gateway; add CF vars there too
# only if that hostname is also put behind Cloudflare Access.
```

Phosphene/H3 stays loopback-only until Phosphene is running behind its own
tunnel route (its port is dynamic; `PHOSPHENE_API_BASE_URL` must then be
relaxed from loopback-only in `normalizePhospheneBaseUrl`). H3 scenes report
unavailable meanwhile; LTX/FLUX are unaffected.

## Verify (P0.9, after setup)

1. From off-LAN (phone hotspot): `curl https://inference.<domain>/health`
   without CF headers → Access 401; with service-token headers → 200.
2. Deployed Vercel app: sign in, generate a still (remote), then a 3s scene;
   watch SSE progress, cancel once, resume with Continue Process.
3. Remote preview/download of the final MP4 through the app.
4. `npm run typecheck && npm run lint && npm test && npm run build`.
