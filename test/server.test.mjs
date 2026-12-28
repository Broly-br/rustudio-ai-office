import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
      state.workspaceFiles = [{
        path: "src/Main.luau",
        content: "return {}",
        version: 2,
        updatedAt: new Date().toISOString(),
        taskId: "luau-output",
        taskTitle: "Create main module",
        role: "luau",
      }];
      state.workspaceHistory = [{
        path: "src/Main.luau",
        content: "return {Old = true}",
        version: 1,
        updatedAt: new Date().toISOString(),
        taskId: "luau-output",
        taskTitle: "Initial main module",
        role: "luau",
      }];
      state.tasks = [{
        id: "luau-output",
        status: "done",
        result: { artifacts: [{ name: "../module.lua", content: "return {}" }] },
      }];
      state.attachments = [{ name: "GameConfig.luau", content: "return {Secret = true}" }];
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
    const publicState = await stateResponse.json();
    assert.equal(publicState.status, "idle");
    assert.deepEqual(publicState.attachments, [{ name: "GameConfig.luau" }]);
    assert.equal(publicState.tasks[0].result.artifacts[0].content, undefined);

    const workspaceResponse = await fetch(`${base}/api/workspace`, {
      headers: { authorization: "Bearer test-access-token" },
    });
    assert.equal(workspaceResponse.status, 200);
    const workspace = await workspaceResponse.json();
    assert.equal(workspace.files[0].path, "src/Main.luau");
    assert.equal(workspace.files[0].historyCount, 1);
    assert.equal(workspace.files[0].content, undefined);
    assert.equal((await fetch(`${base}/api/workspace`)).status, 401);

    const workspaceFileResponse = await fetch(`${base}/api/workspace/file?path=src%2FMain.luau`, {
      headers: { authorization: "Bearer test-access-token" },
    });
    assert.equal((await workspaceFileResponse.json()).file.content, "return {}");
    const workspaceHistoryResponse = await fetch(`${base}/api/workspace/history?path=src%2FMain.luau`, {
      headers: { authorization: "Bearer test-access-token" },
    });
    assert.equal((await workspaceHistoryResponse.json()).history[0].version, 1);

    const workspaceTicketResponse = await fetch(`${base}/api/workspace/download-ticket`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: JSON.stringify({ path: "src/Main.luau" }),
    });
    assert.equal(workspaceTicketResponse.status, 201);
    const { ticket: workspaceTicket } = await workspaceTicketResponse.json();
    const workspaceDownload = await fetch(`${base}/api/artifacts/download?ticket=${encodeURIComponent(workspaceTicket)}`);
    assert.equal(workspaceDownload.status, 200);
    assert.equal(workspaceDownload.headers.get("content-disposition"), 'attachment; filename="Main.luau"');
    assert.equal(await workspaceDownload.text(), "return {}");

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

    const invalidAttachmentResponse = await fetch(`${base}/api/objectives`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: JSON.stringify({
        objective: "Review these project files.",
        attachments: [{ name: "malware.exe", content: "not executable here" }],
      }),
    });
    assert.equal(invalidAttachmentResponse.status, 400);
    assert.match((await invalidAttachmentResponse.json()).error, /Tipo de arquivo não permitido/);

    const oversizedAttachmentResponse = await fetch(`${base}/api/objectives`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: JSON.stringify({
        objective: "Review this oversized file.",
        attachments: [{ name: "Main.luau", content: "a".repeat(32 * 1024 + 1) }],
      }),
    });
    assert.equal(oversizedAttachmentResponse.status, 413);
    assert.match((await oversizedAttachmentResponse.json()).error, /32 KB/);

    const oversizedTotalResponse = await fetch(`${base}/api/objectives`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: JSON.stringify({
        objective: "Review these large files.",
        attachments: Array.from({ length: 4 }, (_, index) => ({
          name: `file${index}.txt`,
          content: "a".repeat(25 * 1024),
        })),
      }),
    });
    assert.equal(oversizedTotalResponse.status, 413);
    assert.match((await oversizedTotalResponse.json()).error, /96 KB/);

    const tooManyAttachmentsResponse = await fetch(`${base}/api/objectives`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: JSON.stringify({
        objective: "Review these files.",
        attachments: Array.from({ length: 6 }, (_, index) => ({ name: `file${index}.txt`, content: "text" })),
      }),
    });
    assert.equal(tooManyAttachmentsResponse.status, 400);
    assert.match((await tooManyAttachmentsResponse.json()).error, /no máximo 5 arquivos/);

    const attachmentResponse = await fetch(`${base}/api/objectives`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: JSON.stringify({
        objective: "Review this Luau module.",
        attachments: [{ name: "../Main.luau", content: "return {}" }],
      }),
    });
    assert.equal(attachmentResponse.status, 503);
    assert.equal(store.snapshot().attachments[0].name, "Main.luau");
    assert.equal(store.snapshot().attachments[0].content, "return {}");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("LLM provider errors reach the API and activity without private prompt fragments", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rustudio-office-llm-error-"));
  const config = {
    host: "127.0.0.1",
    port: 0,
    accessToken: "test-access-token",
    llmApiKey: "test-llm-secret",
    llmModel: "test-model",
    llmBaseUrl: "https://provider.test/v1",
    mcpUrl: null,
    mcpToken: "",
    dataFile: join(directory, "state.json"),
    maxAgentRetries: 1,
  };
  const store = new StateStore(config.dataFile);
  const { server } = await createOfficeServer({ config, store });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const originalFetch = globalThis.fetch;
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const promptFragment = "PRIVATE-OBJECTIVE-EXCERPT-4e31";
  const attachmentFragment = "PRIVATE-ATTACHMENT-EXCERPT-b7a2";
  globalThis.fetch = async (input, init) => {
    const requestUrl = typeof input === "string" ? input : input.href ?? input.url;
    if (requestUrl === "https://provider.test/v1/chat/completions") {
      return Response.json({
        error: {
          code: "unsupported_value",
          type: "invalid_request_error",
          param: "response_format",
          message: `Provider echoed ${promptFragment} and ${attachmentFragment}; key test-llm-secret`,
        },
      }, { status: 400 });
    }
    return originalFetch(input, init);
  };
  try {
    const response = await fetch(`${base}/api/objectives`, {
      method: "POST",
      headers: { authorization: "Bearer test-access-token", "content-type": "application/json" },
      body: JSON.stringify({
        objective: `Create a game using ${promptFragment}.`,
        attachments: [{ name: "Design.txt", content: `Private design notes ${attachmentFragment}.` }],
      }),
    });
    assert.equal(response.status, 400);
    const result = await response.json();
    assert.match(result.error, /code=unsupported_value/);
    assert.match(result.error, /type=invalid_request_error/);
    assert.match(result.error, /param=response_format/);
    assert.doesNotMatch(result.error, /PRIVATE-OBJECTIVE-EXCERPT/);
    assert.doesNotMatch(result.error, /PRIVATE-ATTACHMENT-EXCERPT/);
    assert.doesNotMatch(result.error, /test-llm-secret/);

    const state = store.snapshot();
    assert.equal(state.status, "failed");
    assert.ok(state.events.some((event) => event.message.includes("Planning failed:")));
    assert.equal(state.events.some((event) =>
      event.message.includes(promptFragment) || event.message.includes(attachmentFragment)), false);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("configured PostgreSQL failures do not fall back to the JSON file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rustudio-office-postgres-failure-"));
  const dataFile = join(directory, "state.json");
  const config = {
    host: "127.0.0.1",
    port: 0,
    accessToken: "test-access-token",
    llmApiKey: "",
    llmModel: "",
    llmBaseUrl: "https://provider.test/v1",
    mcpUrl: null,
    mcpToken: "",
    dataFile,
    databaseUrl: "postgresql://127.0.0.1:1/unavailable",
    maxAgentRetries: 1,
  };
  try {
    await assert.rejects(
      () => createOfficeServer({ config }),
      (error) => error.code === "STATE_STORE_UNAVAILABLE" && error.status === 503,
    );
    await assert.rejects(readFile(dataFile), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
