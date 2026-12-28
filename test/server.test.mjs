import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOfficeServer } from "../src/server.mjs";
import { StateStore } from "../src/store.mjs";

test("server protects project APIs and serves the mobile dashboard", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rustudio-office-server-"));
  const config = {
    host: "127.0.0.1",
    port: 0,
    accessToken: "test-access-token",
    llmApiKey: "",
    llmModel: "",
    llmBaseUrl: "https://provider.test/v1",
    mcpUrl: null,
    mcpToken: "",
    dataFile: join(directory, "state.json"),
    maxAgentRetries: 1,
  };
  const store = new StateStore(config.dataFile);
  const { server } = await createOfficeServer({ config, store });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await store.update((state) => {
      state.tasks = [{
        id: "luau-output",
        status: "done",
        result: { artifacts: [{ name: "../module.lua", content: "return {}" }] },
      }];
    });
    const health = await fetch(`${base}/api/health`).then((response) => response.json());
    assert.equal(health.status, "ok");
    assert.equal(health.llmConfigured, false);

    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Escritório virtual/);

    const unauthorized = await fetch(`${base}/api/state`);
    assert.equal(unauthorized.status, 401);
    const invalidToken = await fetch(`${base}/api/state`, {
      headers: { authorization: "Bearer invalid-token" },
    });
    assert.equal(invalidToken.status, 401);
    assert.deepEqual(await invalidToken.json(), { error: "Unauthorized" });

    const stateResponse = await fetch(`${base}/api/state`, {
      headers: { authorization: "Bearer test-access-token" },
    });
    assert.equal(stateResponse.status, 200);
    assert.equal((await stateResponse.json()).status, "idle");

    const ticketResponse = await fetch(`${base}/api/artifacts/luau-output/0/download-ticket`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(ticketResponse.status, 201);
    const { ticket } = await ticketResponse.json();
    const download = await fetch(`${base}/api/artifacts/download?ticket=${encodeURIComponent(ticket)}`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-disposition"), 'attachment; filename="module.lua"');
    assert.equal(await download.text(), "return {}");
    assert.equal((await fetch(`${base}/api/artifacts/download?ticket=${encodeURIComponent(ticket)}`)).status, 404);

    const mcpStatus = await fetch(`${base}/api/mcp/status`, {
      headers: { authorization: "Bearer test-access-token" },
    }).then((response) => response.json());
    assert.equal(mcpStatus.connected, false);

    const objectiveResponse = await fetch(`${base}/api/objectives`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: JSON.stringify({ objective: "Create a survival game." }),
    });
    assert.equal(objectiveResponse.status, 503);
    assert.match((await objectiveResponse.json()).error, /LLM_API_KEY/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
