import { fileURLToPath } from "node:url";

export function loadConfig(env = process.env) {
  const port = Number(env.PORT || 10000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a valid TCP port");
  }

  const baseUrl = (env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  let parsedBaseUrl;
  try {
    parsedBaseUrl = new URL(baseUrl);
  } catch {
    throw new Error("LLM_BASE_URL must be an absolute URL");
  }
  if (!["http:", "https:"].includes(parsedBaseUrl.protocol)) {
    throw new Error("LLM_BASE_URL must use HTTP or HTTPS");
  }

  const mcpUrl = env.RUSTUDIO_MCP_URL?.trim() || null;
  if (mcpUrl) {
    let parsedMcpUrl;
    try {
      parsedMcpUrl = new URL(mcpUrl);
    } catch {
      throw new Error("RUSTUDIO_MCP_URL must be an absolute URL");
    }
    if (!["http:", "https:"].includes(parsedMcpUrl.protocol)) {
      throw new Error("RUSTUDIO_MCP_URL must use HTTP or HTTPS");
    }
  }

  const publicBaseUrl = env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") || null;
  if (publicBaseUrl) {
    let parsedPublicUrl;
    try {
      parsedPublicUrl = new URL(publicBaseUrl);
    } catch {
      throw new Error("PUBLIC_BASE_URL must be an absolute HTTPS origin");
    }
    if (parsedPublicUrl.protocol !== "https:" || parsedPublicUrl.pathname !== "/" || parsedPublicUrl.search || parsedPublicUrl.hash) {
      throw new Error("PUBLIC_BASE_URL must be an HTTPS origin without a path, query, or fragment");
    }
  }

  const oauthEncryptionKey = env.MCP_OAUTH_ENCRYPTION_KEY?.trim() || "";
  if (oauthEncryptionKey && !/^[a-f0-9]{64}$/i.test(oauthEncryptionKey)) {
    throw new Error("MCP_OAUTH_ENCRYPTION_KEY must be 32 bytes encoded as 64 hexadecimal characters");
  }

  const databaseUrl = env.DATABASE_URL?.trim() || null;
  if (databaseUrl) {
    let parsedDatabaseUrl;
    try {
      parsedDatabaseUrl = new URL(databaseUrl);
    } catch {
      throw new Error("DATABASE_URL must be a PostgreSQL connection URL");
    }
    if (!["postgres:", "postgresql:"].includes(parsedDatabaseUrl.protocol)) {
      throw new Error("DATABASE_URL must use the postgres or postgresql scheme");
    }
  }

  return {
    port,
    host: env.HOST || "0.0.0.0",
    accessToken: env.APP_ACCESS_TOKEN ?? "",
    llmApiKey: env.LLM_API_KEY ?? "",
    llmBaseUrl: baseUrl,
    llmModel: env.LLM_MODEL ?? "",
    mcpUrl,
    mcpToken: env.RUSTUDIO_MCP_TOKEN ?? "",
    publicBaseUrl,
    oauthEncryptionKey,
    databaseUrl,
    dataFile: env.DATA_FILE ?? fileURLToPath(new URL("../data/state.json", import.meta.url)),
    maxAgentRetries: 1,
  };
}
