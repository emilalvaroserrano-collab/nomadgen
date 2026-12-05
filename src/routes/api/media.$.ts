import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import {
  cancelMediaRun,
  downloadMediaAsset,
  findMediaRun,
  generationRequest,
  localMediaInfo,
  retryMediaExport,
  startMediaRun,
  watchMediaRun,
} from "@/lib/nomadguard/media-pipeline.server";
import {
  authorizeMediaRequest,
  MacErrorResponse,
  MEDIA_SESSION_COOKIE,
  verifyFirebaseIdToken,
} from "@/lib/nomadguard/media-access.server";

async function mediaRequest(request: Request, splat: string) {
  try {
    // Session mint: exchange a Firebase ID token for an HttpOnly cookie so
    // SSE (EventSource) and server-function RPCs can authorize remotely.
    if (request.method === "POST" && splat === "session") {
      const origin = request.headers.get("origin");
      const url = new URL(request.url);
      if (origin && origin !== url.origin) {
        return Response.json(
          { error: "The media session request must come from this NomadGuard instance." },
          { status: 403 },
        );
      }
      const body = (await request.json().catch(() => null)) as {
        idToken?: unknown;
      } | null;
      const idToken = typeof body?.idToken === "string" ? body.idToken : "";
      if (!(await verifyFirebaseIdToken(idToken))) {
        return Response.json({ error: "Invalid or expired sign-in token." }, { status: 401 });
      }
      const secure = url.protocol === "https:" ? "; Secure" : "";
      return Response.json(
        { ok: true },
        {
          headers: {
            "set-cookie": `${MEDIA_SESSION_COOKIE}=${encodeURIComponent(idToken)}; HttpOnly; Path=/; Max-Age=3000; SameSite=Lax${secure}`,
          },
        },
      );
    }
    await authorizeMediaRequest(request, getRequestIP());
    const [route, id, action, extra] = splat.split("/");
    if (request.method === "GET") {
      if (route === "info" && !id)
        return Response.json(await localMediaInfo(), {
          headers: { "cache-control": "no-store" },
        });
      if (route === "asset" && id && action && !extra)
        return await downloadMediaAsset(request, id, action);
      if (route === "runs" && id && !extra) {
        if (action === "events") return watchMediaRun(id);
        if (!action)
          return Response.json(findMediaRun(id).state, {
            headers: { "cache-control": "no-store" },
          });
      }
    }
    if (request.method === "POST") {
      if (route === "runs" && !id) {
        const body = await request.text();
        if (body.length > 25_000)
          return Response.json(
            { error: "The storyboard request is too large." },
            { status: 413 },
          );
        const input = generationRequest.parse(JSON.parse(body));
        return Response.json(startMediaRun(input), { status: 202 });
      }
      if (route === "runs" && id && action === "retry-export" && !extra) {
        return Response.json(retryMediaExport(id), { status: 202 });
      }
      if (route === "runs" && id && action === "cancel" && !extra) {
        return Response.json(cancelMediaRun(id), { status: 202 });
      }
    }
    return Response.json({ error: "Unknown media endpoint." }, { status: 404 });
  } catch (error) {
    return MacErrorResponse(error);
  }
}

export const Route = createFileRoute("/api/media/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => mediaRequest(request, params._splat ?? ""),
      POST: ({ request, params }) => mediaRequest(request, params._splat ?? ""),
    },
  },
});
