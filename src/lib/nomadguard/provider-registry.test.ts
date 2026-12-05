import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BUILT_IN_DEFAULTS,
  getProvider,
  listProviders,
  resolveProviderConfig,
} from "./provider-registry.ts";

test("built-in defaults: OpenCode gateway LLM, Mac FLUX image, Mac LTX video", () => {
  assert.equal(BUILT_IN_DEFAULTS.llm, "opencode-gateway");
  assert.equal(BUILT_IN_DEFAULTS.image, "mac-flux");
  assert.equal(BUILT_IN_DEFAULTS.video, "mac-ltx");
  for (const kind of ["llm", "image", "video"] as const) {
    const resolved = resolveProviderConfig(kind);
    assert.equal(resolved.providerId, BUILT_IN_DEFAULTS[kind]);
    assert.equal(resolved.source, "default");
    assert.equal(resolved.apiKeyConfigured, false);
  }
});

test("resolution priority: user config wins over global env over defaults", () => {
  const resolved = resolveProviderConfig("video", {
    user: { providerId: "mac-h3", modelId: "hailuo-h3-q8" },
    global: { providerId: "mac-ltx" },
  });
  assert.equal(resolved.providerId, "mac-h3");
  assert.equal(resolved.source, "user");

  const globalOnly = resolveProviderConfig("video", {
    global: { providerId: "mac-h3" },
  });
  assert.equal(globalOnly.providerId, "mac-h3");
  assert.equal(globalOnly.source, "global");
});

test("paid providers are never selected without an explicit configured key", () => {
  const noKey = resolveProviderConfig("video", {
    user: { providerId: "genmagic" },
    global: { providerId: "dashscope" },
  });
  assert.equal(noKey.providerId, "mac-ltx");
  assert.equal(noKey.source, "default");

  const withKey = resolveProviderConfig("video", {
    user: { providerId: "genmagic", apiKeyConfigured: true },
  });
  assert.equal(withKey.providerId, "genmagic");
  assert.equal(withKey.source, "user");
  assert.equal(withKey.apiKeyConfigured, true);
});

test("unknown ids and cross-kind ids fail closed to the next tier", () => {
  const resolved = resolveProviderConfig("image", {
    user: { providerId: "not-a-provider" },
    global: { providerId: "mac-ltx" },
  });
  assert.equal(resolved.providerId, "mac-flux");
  assert.equal(resolved.source, "default");
});

test("registry lists independent LLM, image, and video providers", () => {
  assert.ok(listProviders("llm").some((p) => p.id === "opencode-gateway"));
  assert.ok(listProviders("image").some((p) => p.id === "mac-flux"));
  assert.ok(
    listProviders("video").some((p) => p.id === "mac-ltx") &&
      listProviders("video").some((p) => p.id === "mac-h3"),
  );
  assert.equal(getProvider("mac-h3")?.runtime, "local-mac");
});
