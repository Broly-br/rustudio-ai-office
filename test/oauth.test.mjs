import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateStore } from "../src/store.mjs";
import { RustudioOAuth } from "../src/rustudio-oauth.mjs";

test("RusStudio OAuth uses PKCE, validates the issuer, and encrypts saved tokens", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rustudio-oauth-"));
  const store = new StateStore(join(directory, "state.json"));
  await store.load();
  const config = {
    publicBaseUrl: "https://office.example",
    oauthEncryptionKey: "a".repeat(64),
  };
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("oauth-protected-resource")) {
      return Response.json({
        resource: "https://web.rustudio.org/__mcp/abc123def456",
        authorization_servers: ["https://web.rustudio.org"],
      });
    }
    if (String(url).endsWith("oauth-authorization-server")) {
      return Response.json({
        issuer: "https://web.rustudio.org",
        authorization_endpoint: "https://web.rustudio.org/__mcp_oauth/authorize",
        token_endpoint: "https://web.rustudio.org/__mcp_oauth/token",
        registration_endpoint: "https://web.rustudio.org/__mcp_oauth/register",
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["mcp:tools"],
      });
    }
    if (String(url).endsWith("oauth/register")) {
      return Response.json({ client_id: "office-client", token_endpoint_auth_method: "none" }, { status: 201 });
    }
    if (String(url).endsWith("oauth/token")) {
      const body = new URLSearchParams(options.body);
      if (body.get("grant_type") === "authorization_code") {
        const authorize = new URL(calls.find((call) => call.url.includes("/authorize?"))?.url ?? "https://web.rustudio.org");
        const verifierHash = createHash("sha256").update(body.get("code_verifier")).digest("base64url");
        assert.equal(verifierHash, authorize.searchParams.get("code_challenge"));
        return Response.json({
          access_token: "secret-access-token",
          refresh_token: "secret-refresh-token",
          token_type: "Bearer",
          expires_in: 1,
        });
      }
      return Response.json({
        access_token: "refreshed-access-token",
        refresh_token: "refreshed-refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    throw new Error(`Unexpected OAuth request: ${url}`);
  };

  try {
    const oauth = new RustudioOAuth({ config, store });
    await oauth.load();
    const { authorizationUrl, sessionId } = await oauth.start("https://web.rustudio.org/__mcp/abc123def456");
    const authorize = new URL(authorizationUrl);
    assert.equal(authorize.searchParams.get("session"), "abc123def456");
    assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authorize.searchParams.get("redirect_uri"), "https://office.example/oauth/callback");
    assert.equal(sessionId, "abc123def456");
    calls.push({ url: authorizationUrl, options: {} });

    await assert.rejects(() => oauth.completeCallback({
      state: "wrong-state",
      code: "authorization-code",
      issuer: "https://web.rustudio.org",
    }), /expirou ou o estado/);
    await assert.rejects(() => oauth.completeCallback({
      state: authorize.searchParams.get("state"),
      code: "authorization-code",
      issuer: "https://attacker.example",
    }), /emissor OAuth/);

    await oauth.completeCallback({
      state: authorize.searchParams.get("state"),
      code: "authorization-code",
      issuer: "https://web.rustudio.org",
    });
    assert.equal(oauth.status().connected, true);
    assert.equal(await oauth.accessToken(), "refreshed-access-token");
    const saved = store.snapshot().mcpOAuth;
    assert.ok(saved);
    assert.equal(saved.includes("secret-access-token"), false);

    const restored = new RustudioOAuth({ config, store });
    await restored.load();
    assert.equal(restored.status().endpoint, "https://web.rustudio.org/__mcp/abc123def456");
    assert.equal(await restored.accessToken(), "refreshed-access-token");
    assert.equal(calls.filter((call) => call.url.endsWith("oauth/token")).length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(directory, { recursive: true, force: true });
  }
});

test("OAuth pairing rejects arbitrary endpoints to prevent server-side request forgery", async () => {
  const oauth = new RustudioOAuth({
    config: { publicBaseUrl: "https://office.example", oauthEncryptionKey: "b".repeat(64) },
    store: { snapshot: () => ({ mcpOAuth: null }), update: async () => {} },
  });
  await assert.rejects(() => oauth.start("http://127.0.0.1:8787/mcp"), /relay oficial/);
  await assert.rejects(() => oauth.start("https://attacker.example/__mcp/abcdef012345"), /relay oficial/);
});
