export class RustudioMcpClient {
  #url;
  #token;
  #sessionId = null;
  #requestId = 0;
  #tools = null;

  constructor(url, token) {
    this.#url = url;
    this.#token = token;
  }

  setCredentials(url, token) {
    if (url !== this.#url) {
      this.#sessionId = null;
      this.#tools = null;
    }
    this.#url = url;
    this.#token = token;
  }

  get configured() {
    return Boolean(this.#url && this.#token);
  }

  async #rpc(method, params = {}) {
    const notification = method.startsWith("notifications/");
    const headers = {
      authorization: `Bearer ${this.#token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (this.#sessionId) headers["mcp-session-id"] = this.#sessionId;
    const response = await fetch(this.#url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(notification ? {} : { id: ++this.#requestId }),
        method,
        params,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(20 * 60 * 1000),
    });
    if (notification && (response.status === 202 || response.status === 204)) return null;
    if (!response.ok) throw new Error(`RusStudio MCP respondeu HTTP ${response.status}.`);
    const sessionId = response.headers.get("mcp-session-id");
    if (sessionId) this.#sessionId = sessionId;

    const body = await response.text();
    const contentType = response.headers.get("content-type") ?? "";
    const jsonText = contentType.includes("text/event-stream") || body.startsWith(":")
      || body.startsWith("event:") || body.startsWith("data:")
      ? body.split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .filter(Boolean)
          .at(-1)
      : body;
    if (!jsonText) throw new Error("Resposta MCP vazia.");
    const result = JSON.parse(jsonText);
    if (result.error) throw new Error(result.error.message ?? "Falha na chamada MCP.");
    return result.result;
  }

  async listTools() {
    if (!this.configured) return [];
    if (!this.#sessionId) {
      await this.#rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "rustudio-ai-office", version: "0.3.0" },
      });
      await this.#rpc("notifications/initialized");
    }
    const result = await this.#rpc("tools/list");
    this.#tools = result.tools ?? [];
    return this.#tools.map(({ name, description, inputSchema, annotations }) => ({
      name,
      description,
      inputSchema,
      readOnlyHint: annotations?.readOnlyHint === true,
    }));
  }

  async callTool(name, args) {
    const tools = this.#tools ?? await this.listTools();
    if (!tools.some((tool) => tool.name === name)) {
      throw new Error(`A ferramenta MCP "${name}" não está disponível nesta sessão.`);
    }
    return this.#rpc("tools/call", { name, arguments: args });
  }
}
