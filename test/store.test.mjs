import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
      state.workspaceFiles = [{ path: "Main.luau", content: "return {}", version: 1 }];
      state.workspaceHistory = [{ path: "Main.luau", content: "old", version: 0 }];
      state.mcpOAuth = "encrypted-token-envelope";
      state.mcpOAuthClientId = "registered-client";
      state.mcpOAuthRedirectUri = "https://office.example/oauth/callback";
    });

    test("workspace files and revisions survive store reloads", async () => {
      const directory = await mkdtemp(join(tmpdir(), "rustudio-workspace-store-"));
      const file = join(directory, "state.json");
      try {
        const store = new StateStore(file);
        await store.load();
        await store.update((state) => {
          state.workspaceFiles.push({ path: "src/Main.luau", content: "return {}", version: 2 });
          state.workspaceHistory.push({ path: "src/Main.luau", content: "return {Old = true}", version: 1 });
        });

        const restored = new StateStore(file);
        const state = await restored.load();
        assert.equal(state.workspaceFiles[0].content, "return {}");
        assert.equal(state.workspaceFiles[0].version, 2);
        assert.equal(state.workspaceHistory[0].content, "return {Old = true}");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });

    test("legacy state files load with empty workspace collections", async () => {
      const directory = await mkdtemp(join(tmpdir(), "rustudio-legacy-store-"));
      const file = join(directory, "state.json");
      try {
        await writeFile(file, JSON.stringify({ objective: "old project", tasks: [], approvals: [], events: [] }));
        const state = await new StateStore(file).load();
        assert.deepEqual(state.workspaceFiles, []);
        assert.deepEqual(state.workspaceHistory, []);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    const cleared = await store.reset();
    assert.equal(cleared.objective, null);
    assert.deepEqual(cleared.attachments, []);
    assert.deepEqual(cleared.workspaceFiles, []);
    assert.deepEqual(cleared.workspaceHistory, []);
    assert.equal(cleared.mcpOAuth, "encrypted-token-envelope");
    assert.equal(cleared.mcpOAuthClientId, "registered-client");
    assert.equal(cleared.mcpOAuthRedirectUri, "https://office.example/oauth/callback");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
