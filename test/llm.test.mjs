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
    const body = JSON.parse(request.options.body);
    assert.equal(body.model, "test-model");
    assert.deepEqual(body.response_format, { type: "json_object" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("LLM provider errors preserve safe metadata without exposing echoed prompt fragments", async () => {
  const originalFetch = globalThis.fetch;
  const privatePrompt = "Build a secret base using code excerpt PRIVATE-OBJECTIVE-EXCERPT-92c7.";
  const echoedFragment = "PRIVATE-OBJECTIVE-EXCERPT-92c7";
  globalThis.fetch = async () => Response.json({
    error: {
      message: `Request rejected; echoed fragment: ${echoedFragment}; key test-secret-api-key`,
      type: "invalid_request_error",
      param: "response_format",
      code: "unsupported_value",
    },
  }, { status: 400 });
  try {
    await assert.rejects(
      () => completeJson(config, [{ role: "user", content: privatePrompt }]),
      (error) => {
        assert.equal(error.status, 400);
        assert.match(error.message, /unsupported_value/);
        assert.match(error.message, /invalid_request_error/);
        assert.match(error.message, /response_format/);
        assert.doesNotMatch(error.message, /Request rejected/);
        assert.doesNotMatch(error.message, /PRIVATE-OBJECTIVE-EXCERPT/);
        assert.doesNotMatch(error.message, /test-secret-api-key/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("LLM provider error metadata is omitted when it echoes prompt content", async () => {
  const originalFetch = globalThis.fetch;
  const privateFragment = "ATTACHMENT-SECRET-9b21";
  globalThis.fetch = async () => Response.json({
    error: {
      code: privateFragment,
      type: "invalid_request_error",
      param: privateFragment,
      message: `Invalid request near ${privateFragment}`,
    },
  }, { status: 400 });
  try {
    await assert.rejects(
      () => completeJson(config, [{ role: "user", content: `Use this ${privateFragment} file.` }]),
      (error) => {
        assert.match(error.message, /type=invalid_request_error/);
        assert.doesNotMatch(error.message, /ATTACHMENT-SECRET-9b21/);
        return true;
      },
    );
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
