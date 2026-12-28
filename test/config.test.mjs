import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";

test("configuration validates ports and limits integrations to HTTP(S)", () => {
  assert.equal(loadConfig({ PORT: "9000", LLM_BASE_URL: "https://llm.example/v1" }).port, 9000);
  assert.throws(() => loadConfig({ PORT: "0" }), /PORT/);
  assert.throws(() => loadConfig({ LLM_BASE_URL: "file:///tmp/provider" }), /HTTP or HTTPS/);
  assert.throws(() => loadConfig({ RUSTUDIO_MCP_URL: "tcp://localhost:9000" }), /HTTP or HTTPS/);
  assert.throws(() => loadConfig({ PUBLIC_BASE_URL: "http://office.example" }), /HTTPS origin/);
  assert.throws(() => loadConfig({ MCP_OAUTH_ENCRYPTION_KEY: "short" }), /64 hexadecimal/);
});
