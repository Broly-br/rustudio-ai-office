import test from "node:test";
import assert from "node:assert/strict";
import { completeJson } from "../src/llm.mjs";

const config = {
  llmApiKey: "test-secret-api-key",
  llmModel: "test-model",
  llmBaseUrl: "https://provider.test/v1",
};

test("LLM requests use the configured endpoint, model, and bearer key", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  };
  try {
    assert.deepEqual(await completeJson(config, [{ role: "user", content: "test" }]), { ok: true });
    assert.equal(request.url, "https://provider.test/v1/chat/completions");
    assert.equal(request.options.headers.authorization, "Bearer test-secret-api-key");
    assert.equal(JSON.parse(request.options.body).model, "test-model");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("LLM provider errors are actionable without exposing upstream response contents", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: { message: "invalid key test-secret-api-key" } }),
    { status: 401 },
  );
  try {
    await assert.rejects(
      () => completeJson(config, []),
      (error) => {
        assert.match(error.message, /LLM_API_KEY/);
        assert.doesNotMatch(error.message, /test-secret-api-key/);
        assert.equal(error.status, 401);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("LLM network errors do not expose runtime or request details", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("sensitive transport detail"); };
  try {
    await assert.rejects(
      () => completeJson(config, []),
      (error) => {
        assert.match(error.message, /LLM_BASE_URL/);
        assert.doesNotMatch(error.message, /sensitive transport detail/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
