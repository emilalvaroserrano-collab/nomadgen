import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertPhospheneIdle,
  getPhospheneInfo,
  h3JobFields,
  normalizePhospheneBaseUrl,
} from "./phosphene.server.ts";

test("Phosphene API configuration is restricted to loopback HTTP", () => {
  assert.equal(
    normalizePhospheneBaseUrl("http://127.0.0.1:8931"),
    "http://127.0.0.1:8931",
  );
  assert.equal(
    normalizePhospheneBaseUrl("http://[::1]:8931"),
    "http://[::1]:8931",
  );
  assert.throws(() => normalizePhospheneBaseUrl("https://127.0.0.1:8931"));
  assert.throws(() => normalizePhospheneBaseUrl("http://example.com:8931"));
  assert.throws(() => normalizePhospheneBaseUrl("http://127.0.0.1:8931/path"));
  assert.throws(() =>
    normalizePhospheneBaseUrl("http://user:pass@127.0.0.1:8931"),
  );
});

test("Hailuo H3 requests its advertised 15-second part before trimming short scenes", () => {
  const fields = h3JobFields({
    prompt: "Keep the same traveler, camera and environment.",
    imagePath: "/tmp/phosphene/reference.png",
  }, 15);
  assert.equal(fields.get("engine"), "h3");
  assert.equal(fields.get("mode"), "i2v");
  assert.equal(fields.get("width"), "576");
  assert.equal(fields.get("height"), "1024");
  assert.equal(fields.get("frames"), "361");
  assert.equal(fields.get("frame_rate"), "24");
  assert.equal(fields.get("h3_quality"), "standard");
  assert.equal(fields.get("h3_length"), "15s");
  assert.equal(fields.get("image"), "/tmp/phosphene/reference.png");
});

test("unreachable Phosphene does not block local LTX/FLUX generation", async () => {
  const previous = process.env.PHOSPHENE_API_BASE_URL;
  // Port 1 on loopback refuses connections: nothing is listening there.
  process.env.PHOSPHENE_API_BASE_URL = "http://127.0.0.1:1";
  try {
    const info = await getPhospheneInfo();
    assert.equal(info.configured, true);
    assert.equal(info.available, false);
    assert.equal(info.gpu_busy, false);
    assert.equal(info.queue_len, 0);
    await assertPhospheneIdle();
  } finally {
    if (previous === undefined) delete process.env.PHOSPHENE_API_BASE_URL;
    else process.env.PHOSPHENE_API_BASE_URL = previous;
  }
});
