import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";
import { StateStore, agentRoles } from "./store.mjs";
import { PostgresStateStore } from "./postgres-store.mjs";
import { AgentOrchestrator } from "./agent-orchestrator.mjs";
import { RustudioMcpClient } from "./rustudio-mcp.mjs";
import { RustudioOAuth } from "./rustudio-oauth.mjs";

const publicFiles = new Map([
  ["/", ["../public/index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["../public/app.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["../public/styles.css", "text/css; charset=utf-8"]],
]);
const tickets = new Map();
const artifactTickets = new Map();
const eventClients = new Set();
const MAX_BODY_BYTES = 256 * 1024;
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 32 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 96 * 1024;
const ALLOWED_ATTACHMENT_EXTENSIONS = new Set([
  "lua", "luau", "txt", "md", "json", "xml", "rbxlx", "rbxmx", "csv", "yaml", "yml", "toml",
]);

function json(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }
}

function tokenMatches(supplied, expected) {
  if (!expected || typeof supplied !== "string") return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function validateAttachments(attachments) {
  if (attachments === undefined) return [];
  if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) {
    throw Object.assign(new Error(`Envie no máximo ${MAX_ATTACHMENTS} arquivos por projeto.`), { status: 400 });
  }

  let totalBytes = 0;
  return attachments.map((attachment) => {
    if (!attachment || typeof attachment.name !== "string" || typeof attachment.content !== "string") {
      throw Object.assign(new Error("Cada arquivo deve conter nome e conteúdo de texto."), { status: 400 });
    }

    const name = attachment.name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").trim();
    const extension = name.split(".").pop()?.toLowerCase();
    if (!name || name.length > 120 || !ALLOWED_ATTACHMENT_EXTENSIONS.has(extension)) {
      throw Object.assign(new Error("Tipo de arquivo não permitido. Envie código ou documentos de texto compatíveis."), { status: 400 });
    }
    if (attachment.content.includes("\u0000")) {
      throw Object.assign(new Error(`O arquivo ${name} não parece ser texto.`), { status: 400 });
    }

    const bytes = Buffer.byteLength(attachment.content, "utf8");
    if (bytes > MAX_ATTACHMENT_BYTES) {
      throw Object.assign(new Error(`O arquivo ${name} excede o limite de 32 KB.`), { status: 413 });
    }
    totalBytes += bytes;
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw Object.assign(new Error("O tamanho combinado dos arquivos excede 96 KB."), { status: 413 });
    }
    return { name, content: attachment.content };
  });
}

export async function createOfficeServer(options = {}) {
  const config = options.config ?? loadConfig();
  const store = options.store ?? (config.databaseUrl
    ? new PostgresStateStore(config.databaseUrl)
    : new StateStore(config.dataFile));
  const oauth = new RustudioOAuth({ config, store });
  const mcp = new RustudioMcpClient(config.mcpUrl, config.mcpToken);
  const syncMcpCredentials = async () => {
    const token = await oauth.accessToken();
    mcp.setCredentials(
      oauth.endpoint ?? config.mcpUrl,
      token ?? config.mcpToken,
    );
  };
  try {
    await store.load();
    await oauth.load();
    await syncMcpCredentials();
  } catch (error) {
    try {
      await store.close?.();
    } catch {
      // Preserve the startup error.
    }
    throw error;
  }
  const orchestrator = new AgentOrchestrator({
    store,
    config,
    eventClients,
    approvalHandler: async (name, args) => {
      await syncMcpCredentials();
      if (!mcp.configured) throw Object.assign(new Error("Conecte o RusStudio MCP antes de aprovar ações."), { status: 503 });
      return mcp.callTool(name, args);
    },
    mcpTools: async () => {
      await syncMcpCredentials();
      return mcp.listTools();
    },
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
    try {
      if (request.method === "GET" && url.pathname === "/api/health") {
        return json(response, 200, {
          status: "ok",
          llmConfigured: Boolean(config.llmApiKey && config.llmModel),
          mcpConfigured: mcp.configured,
        });
      }

      if (request.method === "GET" && url.pathname === "/oauth/callback") {
        const result = await oauth.completeCallback({
          state: url.searchParams.get("state"),
          code: url.searchParams.get("code"),
          error: url.searchParams.get("error"),
          issuer: url.searchParams.get("iss"),
        });
        await syncMcpCredentials();
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          "x-content-type-options": "nosniff",
        });
        return response.end(`<meta name="viewport" content="width=device-width,initial-scale=1"><title>RusStudio conectado</title><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;background:#0c111d;color:#f3f6fb"><h1>RusStudio conectado</h1><p>A autorização foi concluída. Volte ao RusStudio AI Office; o token foi guardado criptografado no servidor.</p><p>Sessão: ${result.sessionId.slice(0, 6)}…</p></body>`);
      }

      if (request.method === "GET" && url.pathname === "/api/artifacts/download") {
        const ticket = url.searchParams.get("ticket");
        const record = artifactTickets.get(ticket);
        artifactTickets.delete(ticket);
        if (!record || record.expiresAt < Date.now()) return json(response, 404, { error: "Download link expired." });
        response.writeHead(200, {
          "content-type": "text/plain; charset=utf-8",
          "content-disposition": `attachment; filename="${record.filename}"`,
          "content-length": Buffer.byteLength(record.content),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
        });
        return response.end(record.content);
      }

      if (request.method === "POST" && url.pathname === "/api/event-ticket") {
        if (!tokenMatches(request.headers.authorization?.replace(/^Bearer\s+/i, ""), config.accessToken)) {
          return json(response, 401, { error: "Unauthorized" });
        }
        const ticket = randomBytes(24).toString("base64url");
        const now = Date.now();
        for (const [value, expires] of tickets) if (expires < now) tickets.delete(value);
        if (tickets.size >= 1000) return json(response, 429, { error: "Too many open event tickets." });
        tickets.set(ticket, now + 60_000);
        return json(response, 201, { ticket });
      }

      if (request.method === "GET" && url.pathname === "/api/events") {
        const ticket = url.searchParams.get("ticket");
        const expires = tickets.get(ticket);
        tickets.delete(ticket);
        if (!ticket || !expires || expires < Date.now()) return json(response, 401, { error: "Invalid event ticket" });
        if (eventClients.size >= 20) return json(response, 429, { error: "Too many dashboard event streams." });
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-store",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        response.write(": connected\n\n");
        eventClients.add(response);
        const state = store.snapshot();
        for (const event of state.events.slice(-20)) response.write(`data: ${JSON.stringify(event)}\n\n`);
        const heartbeat = setInterval(() => response.write(": keepalive\n\n"), 25_000);
        response.on("close", () => {
          clearInterval(heartbeat);
          eventClients.delete(response);
        });
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        if (!tokenMatches(request.headers.authorization?.replace(/^Bearer\s+/i, ""), config.accessToken)) {
          return json(response, 401, { error: "Unauthorized" });
        }

        if (request.method === "GET" && url.pathname === "/api/state") {
          const state = store.snapshot();
          delete state.workspaceFiles;
          delete state.workspaceHistory;
          state.attachments = (state.attachments ?? []).map(({ name }) => ({ name }));
          state.tasks = state.tasks.map((task) => ({
            ...task,
            result: task.result
              ? { ...task.result, artifacts: (task.result.artifacts ?? []).map(({ name }) => ({ name })) }
              : task.result,
          }));
          return json(response, 200, state);
        }
        if (request.method === "GET" && url.pathname === "/api/workspace") {
          const state = store.snapshot();
          return json(response, 200, {
            files: (state.workspaceFiles ?? []).map(({ content, ...file }) => ({
              ...file,
              historyCount: (state.workspaceHistory ?? []).filter((entry) => entry.path === file.path).length,
            })),
          });
        }
        if (request.method === "GET" && url.pathname === "/api/workspace/file") {
          const path = url.searchParams.get("path");
          const file = (store.snapshot().workspaceFiles ?? []).find((candidate) => candidate.path === path);
          if (!file) return json(response, 404, { error: "Arquivo do workspace não encontrado." });
          return json(response, 200, { file });
        }
        if (request.method === "GET" && url.pathname === "/api/workspace/history") {
          const path = url.searchParams.get("path");
          if (!path) return json(response, 400, { error: "Informe o caminho do arquivo." });
          const history = (store.snapshot().workspaceHistory ?? []).filter((entry) => entry.path === path);
          return json(response, 200, { history });
        }
        if (request.method === "POST" && url.pathname === "/api/workspace/download-ticket") {
          const body = await readJson(request);
          if (typeof body.path !== "string") return json(response, 400, { error: "Informe o caminho do arquivo." });
          const file = (store.snapshot().workspaceFiles ?? []).find((candidate) => candidate.path === body.path);
          if (!file) return json(response, 404, { error: "Arquivo do workspace não encontrado." });
          const now = Date.now();
          for (const [value, record] of artifactTickets) if (record.expiresAt < now) artifactTickets.delete(value);
          if (artifactTickets.size >= 1000) return json(response, 429, { error: "Too many open artifact downloads." });
          const filename = file.path.split("/").pop().replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100) || "workspace-file.txt";
          const ticket = randomBytes(24).toString("base64url");
          artifactTickets.set(ticket, { filename, content: file.content, expiresAt: now + 60_000 });
          return json(response, 201, { ticket });
        }
        const artifactTicketMatch = url.pathname.match(/^\/api\/artifacts\/([a-z0-9-]{1,48})\/([0-9]{1,2})\/download-ticket$/);
        if (request.method === "POST" && artifactTicketMatch) {
          const [, taskId, artifactIndex] = artifactTicketMatch;
          const task = store.snapshot().tasks.find((candidate) => candidate.id === taskId);
          const artifact = task?.result?.artifacts?.[Number(artifactIndex)];
          if (!artifact || typeof artifact.content !== "string") {
            return json(response, 404, { error: "Artifact not found." });
          }
          const now = Date.now();
          for (const [value, record] of artifactTickets) if (record.expiresAt < now) artifactTickets.delete(value);
          if (artifactTickets.size >= 1000) return json(response, 429, { error: "Too many open artifact downloads." });
          const ticket = randomBytes(24).toString("base64url");
          const filename = String(artifact.name ?? "artifact.txt").split(/[\\/]/).pop()
            .replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100) || "artifact.txt";
          artifactTickets.set(ticket, { filename, content: artifact.content, expiresAt: now + 60_000 });
          return json(response, 201, { ticket });
        }
        if (request.method === "GET" && url.pathname === "/api/agents") {
          const state = store.snapshot();
          return json(response, 200, agentRoles.map((agent) => ({
            ...agent,
            status: ["planning", "running", "reviewing"].includes(state.status) && state.currentAgent === agent.id
              ? "working" : "idle",
          })));
        }
        if (request.method === "GET" && url.pathname === "/api/mcp/tools") {
          await syncMcpCredentials();
          if (!mcp.configured) return json(response, 200, { configured: false, tools: [] });
          return json(response, 200, { configured: true, tools: await mcp.listTools() });
        }
        if (request.method === "GET" && url.pathname === "/api/mcp/status") {
          await syncMcpCredentials();
          const oauthStatus = oauth.status();
          return json(response, 200, {
            connected: oauthStatus.connected || mcp.configured,
            mode: oauthStatus.connected ? "oauth" : mcp.configured ? "bearer" : "disconnected",
            endpoint: oauthStatus.endpoint ?? config.mcpUrl,
            expiresAt: oauthStatus.expiresAt,
          });
        }
        if (request.method === "POST" && url.pathname === "/api/mcp/oauth/start") {
          const body = await readJson(request);
          const result = await oauth.start(body.endpointUrl);
          return json(response, 201, result);
        }
        if (request.method === "POST" && url.pathname === "/api/mcp/disconnect") {
          await oauth.disconnect();
          await syncMcpCredentials();
          return json(response, 200, {
            connected: mcp.configured,
            mode: mcp.configured ? "bearer" : "disconnected",
          });
        }
        if (request.method === "POST" && url.pathname === "/api/objectives") {
          const body = await readJson(request);
          if (typeof body.objective !== "string" || body.objective.trim().length < 8 || body.objective.length > 10_000) {
            return json(response, 400, { error: "Informe um objetivo entre 8 e 10000 caracteres." });
          }
          const attachments = validateAttachments(body.attachments);
          const state = await orchestrator.createObjective(body.objective.trim(), attachments);
          return json(response, 202, state);
        }
        if (request.method === "POST" && url.pathname === "/api/reset") {
          const state = store.snapshot();
          if (["planning", "running", "reviewing", "awaiting_approval"].includes(state.status)
              || state.approvals.some((approval) => approval.status === "pending")) {
            return json(response, 409, { error: "Não é possível limpar enquanto o projeto está em execução." });
          }
          return json(response, 200, await store.reset());
        }
        const approvalMatch = url.pathname.match(/^\/api\/approvals\/([0-9a-f-]+)$/i);
        if (request.method === "POST" && approvalMatch) {
          const body = await readJson(request);
          if (typeof body.approved !== "boolean") return json(response, 400, { error: "approved deve ser true ou false." });
          await orchestrator.approveAction(approvalMatch[1], body.approved);
          return json(response, 200, store.snapshot());
        }
        return json(response, 404, { error: "Not found" });
      }

      if (request.method === "GET" && publicFiles.has(url.pathname)) {
        const [file, contentType] = publicFiles.get(url.pathname);
        const content = await readFile(new URL(file, import.meta.url));
        response.writeHead(200, {
          "content-type": contentType,
          "cache-control": "no-cache",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "content-security-policy": "default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        });
        return response.end(content);
      }
      return json(response, 404, { error: "Not found" });
    } catch (error) {
      return json(response, error.status ?? 500, { error: error.message ?? "Internal server error" });
    }
  });

  return { server, store, orchestrator, oauth };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const config = loadConfig();
  if (!config.accessToken) {
    console.error("APP_ACCESS_TOKEN is required. Generate one with: node -e 'console.log(require(\"node:crypto\").randomBytes(32).toString(\"base64url\"))'");
    process.exitCode = 1;
  } else if (config.host !== "127.0.0.1" && config.accessToken.length < 32) {
    console.error("APP_ACCESS_TOKEN must be at least 32 characters when exposing the coordinator beyond localhost.");
    process.exitCode = 1;
  } else if (config.host !== "127.0.0.1" && (!config.llmApiKey || !config.llmModel)) {
    console.error("LLM_API_KEY and LLM_MODEL are required when exposing the coordinator beyond localhost.");
    process.exitCode = 1;
  } else {
    try {
      const { server, store } = await createOfficeServer({ config });
      server.listen(config.port, config.host, () => {
        console.log(`RusStudio AI Office listening on http://${config.host}:${config.port}`);
      });
      const shutdown = () => {
        server.close(async (error) => {
          if (error) {
            console.error("The coordinator could not shut down cleanly.");
            process.exitCode = 1;
          }
          try {
            await store.close?.();
          } catch {
            console.error("State storage could not close cleanly.");
            process.exitCode = 1;
          }
        });
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    } catch (error) {
      console.error(error.message || "The coordinator could not start.");
      process.exitCode = 1;
    }
  }
}
