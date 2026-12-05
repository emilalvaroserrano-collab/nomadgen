import { firebaseAuth } from "@/lib/firebase";

let mintedForUid: string | null = null;

/**
 * Exchange the signed-in user's Firebase ID token for the HttpOnly
 * `nomad_media_session` cookie (POST /api/media/session). The cookie is
 * what authorizes remote (non-loopback) media requests — SSE EventSource
 * and server-function RPCs send it automatically. No-op on loopback dev
 * and when signed out. The ID token itself is never stored by app code
 * beyond this single request.
 */
export async function ensureMediaSession(): Promise<void> {
  if (typeof window === "undefined") return;
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return;
  const user = firebaseAuth()?.currentUser;
  if (!user || mintedForUid === user.uid) return;
  try {
    const idToken = await user.getIdToken();
    const response = await fetch("/api/media/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken }),
    });
    if (response.ok) mintedForUid = user.uid;
  } catch {
    // Remote media routes will surface an actionable 401 until this succeeds.
  }
}
