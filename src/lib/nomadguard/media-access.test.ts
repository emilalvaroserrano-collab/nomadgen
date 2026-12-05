import assert from "node:assert/strict";
import { test } from "node:test";
import {
  authorizeMediaRequest,
  isLoopbackMediaRequest,
  parseCookieHeader,
} from "./media-access.server.ts";

function request(url: string, init: RequestInit = {}): Request {
  return new Request(url, init);
}

test("cookie parsing finds the media session cookie", () => {
  assert.equal(
    parseCookieHeader("a=1; nomad_media_session=abc%3Ddef; b=2", "nomad_media_session"),
    "abc=def",
  );
  assert.equal(parseCookieHeader("a=1", "nomad_media_session"), null);
  assert.equal(parseCookieHeader(null, "nomad_media_session"), null);
});

test("loopback media requests are authorized without a token (local dev)", async () => {
  await authorizeMediaRequest(request("http://127.0.0.1:8080/api/media/info"), "127.0.0.1");
  await authorizeMediaRequest(request("http://localhost:8080/api/media/info"));
  assert.equal(
    isLoopbackMediaRequest(request("https://nomadgen.vercel.app/api/media/info"), "203.0.113.9"),
    false,
  );
});

test("remote media requests without a valid token are rejected with 401", async () => {
  await assert.rejects(
    authorizeMediaRequest(
      request("https://nomadgen.vercel.app/api/media/info", {
        headers: { authorization: "Bearer not-a-jwt" },
      }),
      "203.0.113.9",
    ),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      (error as { status: unknown }).status === 401,
  );
});

test("cross-site origins are rejected even on loopback", async () => {
  await assert.rejects(
    authorizeMediaRequest(
      request("http://127.0.0.1:8080/api/media/info", {
        headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
      }),
      "127.0.0.1",
    ),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      (error as { status: unknown }).status === 403,
  );
});
