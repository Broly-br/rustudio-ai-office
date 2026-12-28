import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { PostgresStateStore } from "../src/postgres-store.mjs";
import { RustudioOAuth } from "../src/rustudio-oauth.mjs";

class FakePgPool {
  database = { row: null, failNext: null };

  async query(sql, params = []) {
    return this.#run(sql, params, this.database);
  }

  async connect() {
    let transaction = null;
    return {
      query: async (sql, params = []) => {
        const command = sql.replace(/\s+/g, " ").trim().toUpperCase();
        if (command === "BEGIN") {
          transaction = structuredClone(this.database);
          return { rows: [] };
        }
        if (command === "COMMIT") {
          if (transaction) this.database.row = transaction.row;
          transaction = null;
          return { rows: [] };
        }
        if (command === "ROLLBACK") {
          transaction = null;
          return { rows: [] };
        }
        return this.#run(sql, params, transaction ?? this.database);
      },
      release() {},
    };
  }

  async #run(sql, params, database) {
    if (database.failNext) {
      const error = database.failNext;
      database.failNext = null;
      throw error;
    }
    const command = sql.replace(/\s+/g, " ").trim().toUpperCase();
    if (command.startsWith("CREATE TABLE") || command.startsWith("LOCK TABLE")) {
      return { rows: [] };
    }
    if (command.startsWith("INSERT INTO PUBLIC.OFFICE_STATE")) {
      if (!database.row) {
        database.row = {
          payload: JSON.parse(params[0]),
          revision: command.includes("ON CONFLICT") ? 0 : 1,
        };
      }
      return { rows: [] };
    }
    if (command.startsWith("SELECT PAYLOAD, REVISION")) {
      return { rows: database.row ? [structuredClone(database.row)] : [] };
    }
    if (command.startsWith("UPDATE PUBLIC.OFFICE_STATE")) {
      const expectedRevision = command.includes("WHERE ID = 1 AND REVISION = 0")
        ? 0
        : Number(params[1]);
      if (!database.row || database.row.revision !== expectedRevision) return { rows: [] };
      database.row = {
        payload: JSON.parse(params[0]),
        revision: command.includes("REVISION = 1") ? 1 : database.row.revision + 1,
      };
      return { rows: [{ revision: database.row.revision }] };
    }
    throw new Error(`Unexpected SQL in test fake: ${command}`);
  }
}

const databaseUrl = "postgresql://test@localhost/test";

test("remote PostgreSQL URLs cannot disable TLS", () => {
  assert.throws(
    () => new PostgresStateStore("postgresql://db.example/test?sslmode=disable"),
    /must require TLS/,
  );
});

test("PostgreSQL state survives a new store instance and preserves the full workspace", async () => {
  const pool = new FakePgPool();
  const first = new PostgresStateStore(databaseUrl, { pool });
  await first.load();
  await first.update((state) => {
    state.objective = "Build a survival game";
    state.attachments.push({ name: "Design.md", content: "private project context" });
    state.workspaceFiles.push({ path: "src/Main.luau", content: "return {}" });
    state.workspaceHistory.push({ path: "src/Main.luau", version: 1, content: "old" });
    state.events.push({ id: "event-1", message: "saved" });
    state.mcpOAuth = "encrypted-envelope";
    state.mcpOAuthClientId = "registered-client";
    state.mcpOAuthRedirectUri = "https://office.example/oauth/callback";
  });

  const restarted = new PostgresStateStore(databaseUrl, { pool });
  const restored = await restarted.load();
  assert.equal(restored.objective, "Build a survival game");
  assert.equal(restored.attachments[0].content, "private project context");
  assert.equal(restored.workspaceFiles[0].content, "return {}");
  assert.equal(restored.workspaceHistory[0].version, 1);
  assert.equal(restored.events[0].id, "event-1");
  const reset = await restarted.reset();
  assert.equal(reset.objective, null);
  assert.equal(reset.mcpOAuth, "encrypted-envelope");
  assert.equal(reset.mcpOAuthClientId, "registered-client");
});

test("PostgreSQL serializes concurrent updates and rejects stale writers without overwriting", async () => {
  const pool = new FakePgPool();
  const first = new PostgresStateStore(databaseUrl, { pool });
  await first.load();
  await Promise.all(Array.from({ length: 20 }, (_, index) =>
    first.update((state) => { state.tasks.push({ id: `task-${index}` }); })));
  assert.equal(first.snapshot().tasks.length, 20);

  const staleWriter = new PostgresStateStore(databaseUrl, { pool });
  await staleWriter.load();
  await first.update((state) => { state.objective = "newer state"; });
  await assert.rejects(
    () => staleWriter.update((state) => { state.objective = "stale overwrite"; }),
    (error) => error.code === "STATE_STORE_CONFLICT" && error.status === 409,
  );
  assert.equal(staleWriter.snapshot().objective, null);
  const latest = new PostgresStateStore(databaseUrl, { pool });
  assert.equal((await latest.load()).objective, "newer state");
});

test("JSON import is idempotent and refuses to replace different PostgreSQL data", async () => {
  const pool = new FakePgPool();
  const store = new PostgresStateStore(databaseUrl, { pool });
  await store.load();
  const legacyState = {
    objective: "Recover this project",
    status: "idle",
    tasks: [],
    approvals: [],
    events: [],
    mcpOAuth: JSON.stringify({ version: 1, iv: "iv", tag: "tag", ciphertext: "ciphertext" }),
  };
  assert.equal(await store.importState(legacyState), "imported");
  assert.equal(await store.importState(legacyState), "already-imported");
  assert.deepEqual(pool.database.row.payload.workspaceFiles, []);
  await assert.rejects(
    () => store.importState({ ...legacyState, objective: "different project" }),
    (error) => error.code === "STATE_IMPORT_CONFLICT" && error.status === 409,
  );
  assert.equal(pool.database.row.payload.objective, "Recover this project");
});

test("failed PostgreSQL writes keep the previous snapshot and report no success", async () => {
  const pool = new FakePgPool();
  const store = new PostgresStateStore(databaseUrl, { pool });
  await store.load();
  const before = store.snapshot();
  pool.database.failNext = new Error("sensitive connection detail");
  await assert.rejects(
    () => store.update((state) => { state.objective = "must not be saved"; }),
    (error) => error.status === 503 && !error.message.includes("sensitive"),
  );
  assert.deepEqual(store.snapshot(), before);
  assert.equal(pool.database.row.payload.objective, null);
  await store.update((state) => { state.objective = "retry succeeds"; });
  assert.equal(store.snapshot().objective, "retry succeeds");
});

test("encrypted OAuth credentials survive PostgreSQL restart and remain encrypted", async () => {
  const pool = new FakePgPool();
  const store = new PostgresStateStore(databaseUrl, { pool });
  await store.load();
  const key = "a".repeat(64);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  const tokenRecord = {
    endpoint: "https://web.rustudio.org/__mcp/abc123def456",
    clientId: "office-client",
    tokenEndpoint: "https://web.rustudio.org/__mcp_oauth/token",
    accessToken: "postgres-access-token",
    refreshToken: "postgres-refresh-token",
    expiresAt: Date.now() + 60 * 60 * 1000,
  };
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(tokenRecord), "utf8"),
    cipher.final(),
  ]);
  const encrypted = JSON.stringify({
    version: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
  await store.update((state) => { state.mcpOAuth = encrypted; });
  assert.equal(encrypted.includes("postgres-access-token"), false);
  assert.equal(encrypted.includes("postgres-refresh-token"), false);

  const restartedStore = new PostgresStateStore(databaseUrl, { pool });
  await restartedStore.load();
  const restartedOAuth = new RustudioOAuth({
    config: { oauthEncryptionKey: key },
    store: restartedStore,
  });
  await restartedOAuth.load();
  assert.equal(await restartedOAuth.accessToken(), "postgres-access-token");
  assert.equal(restartedOAuth.status().connected, true);
});
