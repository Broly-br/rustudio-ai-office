import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const OFFICIAL_RELAY_HOST = "web.rustudio.org";
const TRANSACTION_TTL_MS = 10 * 60 * 1000;

function encryptRecord(value, keyHex) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
}

function decryptRecord(envelope, keyHex) {
  const parsed = JSON.parse(envelope);
  if (parsed.version !== 1) throw new Error("Unsupported RusStudio OAuth token storage version.");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), Buffer.from(parsed.iv, "base64"));
  decipher.setAuthTag(Buffer.from(parsed.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(parsed.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(plaintext);
}

function validateEndpoint(input) {
  if (typeof input !== "string" || input.length > 500) {
    throw Object.assign(new Error("Cole o URL MCP mostrado no painel do RusStudio."), { status: 400 });
  }
  let endpoint;
  try {
    endpoint = new URL(input);
  } catch {
    throw Object.assign(new Error("O URL MCP não é válido."), { status: 400 });
  }
  const match = endpoint.pathname.match(/^\/__mcp\/([a-zA-Z0-9_-]{8,64})(?:\/mcp)?\/?$/);
  if (endpoint.protocol !== "https:" || endpoint.hostname !== OFFICIAL_RELAY_HOST
      || endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !match) {
    throw Object.assign(new Error(`Use um URL HTTPS /__mcp/<sessão> do relay oficial ${OFFICIAL_RELAY_HOST}.`), { status: 400 });
  }
  return {
    endpoint: new URL(`/__mcp/${match[1]}`, endpoint.origin).toString(),
    sessionId: match[1],
    origin: endpoint.origin,
  };
}

async function fetchJson(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(`OAuth do RusStudio não respondeu: ${error.message}`);
  }
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`OAuth do RusStudio retornou uma resposta inválida (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(`OAuth do RusStudio respondeu HTTP ${response.status}: ${String(body.error_description ?? body.error ?? "request failed").slice(0, 300)}`);
  }
  return body;
}

export class RustudioOAuth {
  #config;
  #store;
  #transactions = new Map();
  #record = null;

  constructor({ config, store }) {
    this.#config = config;
    this.#store = store;
  }

  async load() {
    const encrypted = this.#store.snapshot().mcpOAuth;
    if (!encrypted) return;
    if (!this.#config.oauthEncryptionKey) {
      throw new Error("MCP_OAUTH_ENCRYPTION_KEY is required to unlock the saved RusStudio connection.");
    }
    this.#record = decryptRecord(encrypted, this.#config.oauthEncryptionKey);
  }

  async start(endpointInput) {
    if (!this.#config.publicBaseUrl) {
      throw Object.assign(new Error("Configure PUBLIC_BASE_URL com o endereço HTTPS público do coordenador antes de conectar o relay."), { status: 503 });
    }
    if (!this.#config.oauthEncryptionKey) {
      throw Object.assign(new Error("Configure MCP_OAUTH_ENCRYPTION_KEY no servidor para salvar a conexão OAuth criptografada."), { status: 503 });
    }
    const { endpoint, sessionId, origin } = validateEndpoint(endpointInput);
    const resourceMetadata = await fetchJson(
      `${origin}/.well-known/oauth-protected-resource${new URL(endpoint).pathname}`,
    );
    if (resourceMetadata.resource !== endpoint
        || !Array.isArray(resourceMetadata.authorization_servers)
        || !resourceMetadata.authorization_servers.includes(origin)) {
      throw new Error("O relay RusStudio anunciou um authorization server inesperado.");
    }
    const authorizationMetadata = await fetchJson(`${origin}/.well-known/oauth-authorization-server`);
    if (authorizationMetadata.issuer !== origin) {
      throw new Error("O emissor OAuth anunciado pelo relay não corresponde ao domínio oficial.");
    }
    const authEndpoint = new URL(authorizationMetadata.authorization_endpoint);
    const tokenEndpoint = new URL(authorizationMetadata.token_endpoint);
    const registrationEndpoint = new URL(authorizationMetadata.registration_endpoint);
    if ([authEndpoint, tokenEndpoint, registrationEndpoint].some((url) =>
      url.protocol !== "https:" || url.origin !== origin)) {
      throw new Error("Os endpoints OAuth anunciados pelo relay não correspondem ao domínio oficial.");
    }
    if (!authorizationMetadata.code_challenge_methods_supported?.includes("S256")
        || !authorizationMetadata.scopes_supported?.includes("mcp:tools")) {
      throw new Error("O relay não oferece PKCE S256, exigido para a conexão segura.");
    }

    const redirectUri = new URL("/oauth/callback", this.#config.publicBaseUrl).toString();
    const savedClient = this.#store.snapshot();
    let clientId = savedClient.mcpOAuthRedirectUri === redirectUri ? savedClient.mcpOAuthClientId : null;
    if (typeof clientId !== "string" || !clientId) {
      const registration = await fetchJson(registrationEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "RusStudio AI Office",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
        }),
      });
      if (typeof registration.client_id !== "string" || !registration.client_id) {
        throw new Error("O relay não registrou o cliente OAuth.");
      }
      if (registration.token_endpoint_auth_method !== "none") {
        throw new Error("O relay não registrou um cliente OAuth público sem segredo.");
      }
      clientId = registration.client_id;
      await this.#store.update((state) => {
        state.mcpOAuthClientId = clientId;
        state.mcpOAuthRedirectUri = redirectUri;
      });
    }

    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const now = Date.now();
    for (const [key, transaction] of this.#transactions) {
      if (transaction.expiresAt < now) this.#transactions.delete(key);
    }
    if (this.#transactions.size >= 8) {
      throw Object.assign(new Error("Há muitas tentativas OAuth abertas. Termine ou aguarde uma expirar."), { status: 429 });
    }
    this.#transactions.set(state, {
      endpoint,
      sessionId,
      redirectUri,
      clientId,
      tokenEndpoint: tokenEndpoint.toString(),
      issuer: origin,
      verifier,
      expiresAt: now + TRANSACTION_TTL_MS,
    });

    const authorize = new URL(authEndpoint);
    authorize.searchParams.set("client_id", clientId);
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("state", state);
    authorize.searchParams.set("code_challenge", challenge);
    authorize.searchParams.set("code_challenge_method", "S256");
    authorize.searchParams.set("resource", endpoint);
    authorize.searchParams.set("session", sessionId);
    authorize.searchParams.set("scope", "mcp:tools");
    return { authorizationUrl: authorize.toString(), sessionId };
  }

  async completeCallback({ state, code, error, issuer }) {
    const transaction = this.#transactions.get(state);
    if (!transaction) {
      throw Object.assign(new Error("A autorização expirou ou o estado OAuth não confere. Inicie a conexão novamente."), { status: 400 });
    }
    if (transaction.expiresAt < Date.now()) {
      this.#transactions.delete(state);
      throw Object.assign(new Error("A autorização expirou ou o estado OAuth não confere. Inicie a conexão novamente."), { status: 400 });
    }
    if (issuer !== transaction.issuer) {
      throw Object.assign(new Error("O emissor OAuth não corresponde ao relay RusStudio autorizado."), { status: 400 });
    }
    this.#transactions.delete(state);
    if (error || typeof code !== "string" || !code) {
      throw Object.assign(new Error("A autorização do RusStudio foi recusada ou não retornou um código."), { status: 400 });
    }

    const tokens = await fetchJson(transaction.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: transaction.clientId,
        redirect_uri: transaction.redirectUri,
        code_verifier: transaction.verifier,
      }),
    });
    if (tokens.token_type?.toLowerCase() !== "bearer" || typeof tokens.access_token !== "string"
        || typeof tokens.refresh_token !== "string" || !Number.isFinite(Number(tokens.expires_in))
        || Number(tokens.expires_in) <= 0) {
      throw new Error("O relay não retornou os tokens esperados.");
    }
    this.#record = {
      endpoint: transaction.endpoint,
      clientId: transaction.clientId,
      tokenEndpoint: transaction.tokenEndpoint,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: Date.now() + Number(tokens.expires_in) * 1000,
    };
    await this.#persist();
    return { sessionId: transaction.sessionId };
  }

  async accessToken() {
    if (!this.#record) return null;
    if (this.#record.expiresAt > Date.now() + 30_000) return this.#record.accessToken;
    const tokens = await fetchJson(this.#record.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: this.#record.refreshToken,
        client_id: this.#record.clientId,
      }),
    });
    if (tokens.token_type?.toLowerCase() !== "bearer" || typeof tokens.access_token !== "string"
        || !Number.isFinite(Number(tokens.expires_in)) || Number(tokens.expires_in) <= 0) {
      throw new Error("O relay não renovou o token OAuth.");
    }
    this.#record.accessToken = tokens.access_token;
    if (typeof tokens.refresh_token === "string") this.#record.refreshToken = tokens.refresh_token;
    this.#record.expiresAt = Date.now() + Number(tokens.expires_in) * 1000;
    await this.#persist();
    return this.#record.accessToken;
  }

  status() {
    if (!this.#record) return { connected: false, endpoint: null, expiresAt: null };
    return {
      connected: true,
      endpoint: this.#record.endpoint,
      expiresAt: new Date(this.#record.expiresAt).toISOString(),
    };
  }

  async disconnect() {
    this.#record = null;
    await this.#store.update((state) => { state.mcpOAuth = null; });
  }

  get endpoint() {
    return this.#record?.endpoint ?? null;
  }

  async #persist() {
    const encrypted = encryptRecord(this.#record, this.#config.oauthEncryptionKey);
    await this.#store.update((state) => { state.mcpOAuth = encrypted; });
  }
}
