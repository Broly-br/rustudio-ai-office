import test from "node:test";
import assert from "node:assert/strict";
import { RustudioMcpClient } from "../src/rustudio-mcp.mjs";

test("MCP client initializes, discovers tools, and calls only a listed tool", async () => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ body, headers: init.headers });
    if (body.method === "initialize") {
      return Response.json({ result: { protocolVersion: "2025-06-18" } }, { headers: { "mcp-session-id": "session-1" } });
    }
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "tools/list") {
      return Response.json({ result: { tools: [{ name: "read_place", description: "Read a place" }] } });
    }
    return new Response(': keepalive\n\ndata: {"result":{"content":[{"type":"text","text":"ok"}]}}\n\n', {
      headers: { "content-type": "text/event-stream" },
    });
  };
  try {
    const client = new RustudioMcpClient("https://example.test/mcp", "secret");
    const tools = await client.listTools();
    assert.equal(tools[0].name, "read_place");
    const result = await client.callTool("read_place", { path: "Workspace" });
    assert.equal(result.content[0].text, "ok");
    assert.equal(requests.length, 4);
    assert.equal(requests[0].body.params.clientInfo.version, "0.3.0");
    assert.equal(requests[1].body.id, undefined);
    assert.equal(requests[2].headers["mcp-session-id"], "session-1");
    await assert.rejects(() => client.callTool("delete_everything", {}), /não está disponível/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("MCP client refuses to call a tool when no endpoint is configured", async () => {
  const client = new RustudioMcpClient(null, null);
  assert.deepEqual(await client.listTools(), []);
  await assert.rejects(() => client.callTool("write", {}), /não está disponível/);
});
