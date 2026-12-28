import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";

test("configuration validates ports and limits integrations to HTTP(S)", () => {
  assert.equal(loadConfig({}).port, 10000);
  assert.equal(loadConfig({}).host, "0.0.0.0");
  assert.equal(loadConfig({ PORT: "9000", LLM_BASE_URL: "https://llm.example/v1" }).port, 9000);
  assert.equal(loadConfig({}).databaseUrl, null);
  assert.equal(loadConfig({ DATABASE_URL: "postgresql://localhost/db" }).databaseUrl,
    "postgresql://localhost/db");
  assert.equal(loadConfig({ HOST: "127.0.0.1", PORT: "8787" }).host, "127.0.0.1");
  assert.equal(loadConfig({ HOST: "127.0.0.1", PORT: "8787" }).port, 8787);
  assert.throws(() => loadConfig({ PORT: "0" }), /PORT/);
  assert.throws(() => loadConfig({ LLM_BASE_URL: "file:///tmp/provider" }), /HTTP or HTTPS/);
  assert.throws(() => loadConfig({ RUSTUDIO_MCP_URL: "tcp://localhost:9000" }), /HTTP or HTTPS/);
  assert.throws(() => loadConfig({ PUBLIC_BASE_URL: "http://office.example" }), /HTTPS origin/);
  assert.throws(() => loadConfig({ MCP_OAUTH_ENCRYPTION_KEY: "short" }), /64 hexadecimal/);
  assert.throws(() => loadConfig({ DATABASE_URL: "https://database.example" }), /postgres or postgresql/);
});
