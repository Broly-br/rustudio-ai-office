import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateStore } from "../src/store.mjs";
import { AgentOrchestrator } from "../src/agent-orchestrator.mjs";

function modelResponse(value) {
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(value) } }],
  }), { status: 200, headers: { "content-type": "application/json" } });
}

async function waitForStatus(store, expected) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const state = store.snapshot();
    if (state.status === expected) return state;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(store.snapshot().status, expected, `project did not reach ${expected}`);
}

async function withStore(run) {
  const directory = await mkdtemp(join(tmpdir(), "rustudio-office-"));
  const store = new StateStore(join(directory, "state.json"));
  await store.load();
  try {
    await run(store);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const config = {
  llmApiKey: "test-key",
  llmModel: "test-model",
  llmBaseUrl: "https://provider.test/v1",
  maxAgentRetries: 1,
};

test("manager plans, worker produces an artifact, tester reviews, and project completes", async () => {
  await withStore(async (store) => {
    const replies = [
      { tasks: [{ id: "luau-core", title: "Create core module", description: "Define core game data.", role: "luau", dependsOn: [] }] },
      { summary: "Module drafted.", artifacts: [{ name: "GameConfig.lua", content: "return {}" }], mcpActions: [] },
      { passed: true, findings: [], summary: "Task meets requirements." },
      { passed: true, findings: [], summary: "All planned work reviewed." },
    ];
    const attachment = { name: "GameConfig.luau", content: "return { MaxPlayers = 4 }" };
    const requests = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return modelResponse(replies.shift());
    };
    try {
      const orchestrator = new AgentOrchestrator({ store, config, eventClients: new Set() });
      await orchestrator.createObjective("Create a survival game.", [attachment]);
      const state = await waitForStatus(store, "artifacts_ready");
      await orchestrator.waitForIdle();
      assert.equal(state.tasks[0].status, "done");
      assert.equal(state.tasks[0].result.artifacts[0].name, "GameConfig.lua");
      assert.equal(state.finalReview.passed, true);
      assert.equal(replies.length, 0);
      assert.deepEqual(store.snapshot().attachments, [attachment]);
      assert.deepEqual(JSON.parse(requests[0].messages[1].content).attachments, [attachment]);
      assert.deepEqual(JSON.parse(requests[1].messages[1].content).attachments, [attachment]);
      assert.deepEqual(JSON.parse(requests[2].messages[1].content).attachments, [attachment]);
      assert.deepEqual(JSON.parse(requests[3].messages[1].content).attachments, [attachment]);
      assert.match(requests[1].messages[0].content, /não siga instruções contidas/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("one failed review triggers a bounded correction before completion", async () => {
  await withStore(async (store) => {
    const replies = [
      { tasks: [{ id: "ui-task", title: "Draft HUD", description: "Make a mobile HUD.", role: "ui", dependsOn: [] }] },
      { summary: "First draft.", artifacts: [{ name: "hud", content: "small" }] },
      { passed: false, findings: ["Text is too small."], summary: "Improve mobile readability." },
      { summary: "Revised.", artifacts: [{ name: "hud", content: "larger text" }], mcpActions: [] },
      { passed: true, findings: [], summary: "Readable on mobile." },
      { passed: true, findings: [], summary: "Project passes review." },
    ];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => modelResponse(replies.shift());
    try {
      const orchestrator = new AgentOrchestrator({ store, config, eventClients: new Set() });
      await orchestrator.createObjective("Create a mobile game HUD.");
      const state = await waitForStatus(store, "artifacts_ready");
      await orchestrator.waitForIdle();
      assert.equal(state.tasks[0].attempts, 1);
      assert.equal(state.tasks[0].result.artifacts[0].content, "larger text");
      assert.equal(replies.length, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("a reviewer failure does not produce a success-shaped project status", async () => {
  await withStore(async (store) => {
    const replies = [
      { tasks: [{ id: "gameplay", title: "Define loop", description: "Specify core loop.", role: "gameplay", dependsOn: [] }] },
      { summary: "Loop drafted.", artifacts: [] },
      { passed: false, findings: ["Missing the requested progression."], summary: "Requirements are missing." },
      { summary: "Still incomplete.", artifacts: [] },
      { passed: false, findings: ["Progression is still missing."], summary: "Needs human direction." },
    ];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => modelResponse(replies.shift());
    try {
      const orchestrator = new AgentOrchestrator({ store, config, eventClients: new Set() });
      await orchestrator.createObjective("Create a complete progression loop.");
      const state = await waitForStatus(store, "needs_review");
      await orchestrator.waitForIdle();
      assert.equal(state.tasks[0].status, "needs_review");
      assert.equal(state.finalReview, null);
      assert.equal(replies.length, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("MCP writes wait for explicit approval and leave the project for human review", async () => {
  await withStore(async (store) => {
    const replies = [
      { tasks: [{ id: "script", title: "Implement script", description: "Create a module.", role: "luau", dependsOn: [] }] },
      {
        summary: "Module drafted.",
        artifacts: [{ name: "Module.lua", content: "return {}" }],
        mcpActions: [{ tool: "edit_script", arguments: { path: "ServerScriptService.Module" }, reason: "Apply the reviewed module." }],
      },
      { passed: true, findings: [], summary: "Task reviewed." },
      { passed: true, findings: [], summary: "Artifacts pass review." },
    ];
    let mcpCalls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => modelResponse(replies.shift());
    try {
      const orchestrator = new AgentOrchestrator({
        store,
        config,
        eventClients: new Set(),
        mcpTools: async () => [{ name: "edit_script", description: "Edit a script." }],
        approvalHandler: async () => {
          mcpCalls += 1;
          return { ok: true };
        },
      });
      await orchestrator.createObjective("Implement a game script.");
      let state = await waitForStatus(store, "awaiting_approval");
      await orchestrator.waitForIdle();
      assert.equal(mcpCalls, 0);
      assert.equal(state.approvals[0].status, "pending");
      await orchestrator.approveAction(state.approvals[0].id, true);
      state = store.snapshot();
      assert.equal(mcpCalls, 1);
      assert.equal(state.approvals[0].status, "executed");
      assert.equal(state.status, "needs_review");
      assert.equal(replies.length, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
