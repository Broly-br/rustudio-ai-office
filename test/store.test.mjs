import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateStore } from "../src/store.mjs";

test("clearing a project preserves the encrypted RusStudio connection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rustudio-store-"));
  const store = new StateStore(join(directory, "state.json"));
  await store.load();
  try {
    await store.update((state) => {
      state.objective = "old project";
      state.attachments = [{ name: "Main.luau", content: "return {}" }];
      state.mcpOAuth = "encrypted-token-envelope";
      state.mcpOAuthClientId = "registered-client";
      state.mcpOAuthRedirectUri = "https://office.example/oauth/callback";
    });
    const cleared = await store.reset();
    assert.equal(cleared.objective, null);
    assert.deepEqual(cleared.attachments, []);
    assert.equal(cleared.mcpOAuth, "encrypted-token-envelope");
    assert.equal(cleared.mcpOAuthClientId, "registered-client");
    assert.equal(cleared.mcpOAuthRedirectUri, "https://office.example/oauth/callback");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
