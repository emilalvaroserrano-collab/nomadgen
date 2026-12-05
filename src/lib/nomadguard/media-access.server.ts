import { createRemoteJWKSet, jwtVerify } from "jose";
import { ZodError } from "zod";
import { MediaError } from "./media-error.ts";

export const MEDIA_SESSION_COOKIE = "nomad_media_session";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const LOCAL_ADDRESSES = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

const FIREBASE_PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID?.trim() || "beatrice-os";

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

export function parseCookieHeader(
  header: string | null,
  name: string,
): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("=")) || null;
  }
  return null;
}

export async function verifyFirebaseIdToken(token: string): Promise<boolean> {
  if (!token) return false;
  try {
    jwks ??= createRemoteJWKSet(
      new URL(
        "https://www.googleapis.com/serviceaccount/v1/jwk/securetoken@system.gserviceaccount.com",
      ),
    );
    const { payload } = await jwtVerify(token, jwks, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });
    return typeof payload.sub === "string" && payload.sub.length > 0;
  } catch {
    return false;
  }
}

/** Loopback = the dev origin on the Mac itself. No auth needed there. */
export function isLoopbackMediaRequest(request: Request, ip?: string): boolean {
  const url = new URL(request.url);
  return (
    LOCAL_HOSTS.includes(url.hostname) &&
    (!ip || LOCAL_ADDRESSES.includes(ip))
  );
}

function assertSameOrigin(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  if (
    (origin && origin !== url.origin) ||
    request.headers.get("sec-fetch-site") === "cross-site"
  ) {
    throw new MediaError(
      403,
      "The media request must come from this NomadGuard instance.",
    );
  }
}

/**
 * Browser → app-server gate for media endpoints.
 *
 * - Loopback dev: allowed as before (same-origin enforced).
 * - Any other origin (production Vercel): requires a verified Firebase ID
 *   token, sent either as `Authorization: Bearer …` or via the HttpOnly
 *   `nomad_media_session` cookie minted by POST /api/media/session (the
 *   cookie path is what lets EventSource SSE and server-function RPCs work
 *   remotely). Signed-out remote requests get an actionable 401.
 */
export async function authorizeMediaRequest(
  request: Request,
  ip?: string,
): Promise<void> {
  assertSameOrigin(request);
  if (isLoopbackMediaRequest(request, ip)) return;
  const authorization = request.headers.get("authorization") ?? "";
  const bearer = authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice(7).trim()
    : "";
  const cookieToken =
    parseCookieHeader(request.headers.get("cookie"), MEDIA_SESSION_COOKIE) ??
    "";
  if (
    (await verifyFirebaseIdToken(bearer)) ||
    (await verifyFirebaseIdToken(cookieToken))
  )
    return;
  throw new MediaError(
    401,
    "Sign in to use remote media generation. (Local dev on this Mac's loopback address needs no sign-in.)",
  );
}

export function requireLocalMediaRequest(request: Request, ip?: string) {
  assertSameOrigin(request);
  if (!isLoopbackMediaRequest(request, ip)) {
    throw new MediaError(
      403,
      "Open NomadGuard on the Mac's loopback address to use local media generation.",
    );
  }
}

export function MacErrorResponse(error: unknown) {
  const invalid = error instanceof ZodError || error instanceof SyntaxError;
  const status =
    error instanceof MediaError ? error.status : invalid ? 400 : 502;
  const message =
    error instanceof Error
      ? error.message
      : "The Mac media request failed.";
  return Response.json({ error: message.slice(0, 600) }, { status });
}
