import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PostgresStateStore } from "../src/postgres-store.mjs";

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? "";

function assertDisposableLocalDatabase(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("TEST_DATABASE_URL must be a PostgreSQL URL for a local disposable test database.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (!["localhost", "127.0.0.1", "::1"].includes(hostname)
      || url.pathname !== "/rustudio_test") {
    throw new Error("PostgreSQL integration tests only accept loopback host and database name rustudio_test; Neon is not allowed.");
  }
}

if (testDatabaseUrl) assertDisposableLocalDatabase(testDatabaseUrl);

test("PostgreSQL 18 integration: full state round-trip, safe import, concurrent writers, and failures", {
  skip: !testDatabaseUrl,
}, async () => {
  const searchPathUrl = new URL(testDatabaseUrl);
  searchPathUrl.searchParams.set("options", "-csearch_path=pg_catalog");
  const pool = new Pool({
    connectionString: searchPathUrl.toString(),
    max: 3,
    connectionTimeoutMillis: 1_000,
  });
  let store;

  try {
    const version = await pool.query("SHOW server_version_num");
    const serverVersion = Number(version.rows[0].server_version_num);
    assert.ok(serverVersion >= 180000 && serverVersion < 190000, "integration database must be PostgreSQL 18");

    const tableCheck = await pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name = 'office_state'
       ) AS exists`,
    );
    if (tableCheck.rows[0].exists) {
      const existing = await pool.query("SELECT COUNT(*)::int AS count FROM public.office_state");
      assert.equal(existing.rows[0].count, 0, "use an empty disposable rustudio_test database");
    }

    store = new PostgresStateStore(searchPathUrl.toString(), { pool });
    await store.load();
    const actualTable = await pool.query(
      `SELECT table_schema FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'office_state'`,
    );
    assert.deepEqual(actualTable.rows, [{ table_schema: "public" }]);

    const oauthEnvelope = JSON.stringify({
      version: 1,
      iv: "fixture-iv",
      tag: "fixture-tag",
      ciphertext: "opaque-fixture-ciphertext",
    });
    const legacyState = {
      objective: "Preserve complete legacy state",
      status: "needs_review",
      currentAgent: "tester",
      tasks: [{ id: "task-1", status: "done", result: { artifacts: [{ name: "Main.luau", content: "return {}" }] } }],
      attachments: [{ name: "Design.md", content: "fixture context" }],
      workspaceFiles: [{ path: "src/Main.luau", content: "return {}", version: 2 }],
      workspaceHistory: [{ path: "src/Main.luau", content: "return {Old = true}", version: 1 }],
      approvals: [{ id: "approval-1", status: "rejected" }],
      events: [{ id: "event-1", agent: "tester", message: "reviewed" }],
      mcpOAuth: oauthEnvelope,
      mcpOAuthClientId: "fixture-client",
      mcpOAuthRedirectUri: "https://office.example/oauth/callback",
      updatedAt: "2026-01-02T03:04:05.000Z",
      legacyExtension: { retained: true, nested: ["one", 2, null] },
    };

    assert.equal(await store.importState(legacyState), "imported");
    assert.equal(await store.importState(legacyState), "already-imported");

    const restarted = new PostgresStateStore(searchPathUrl.toString(), { pool });
    const restored = await restarted.load();
    assert.deepEqual(restored, legacyState);
    assert.equal(restored.mcpOAuth, oauthEnvelope);

    await assert.rejects(
      () => restarted.importState({ ...legacyState, objective: "different payload" }),
      (error) => error.code === "STATE_IMPORT_CONFLICT" && error.status === 409,
    );
    assert.deepEqual((await restarted.load()).objective, legacyState.objective);

    const firstWriter = new PostgresStateStore(searchPathUrl.toString(), { pool });
    const secondWriter = new PostgresStateStore(searchPathUrl.toString(), { pool });
    await Promise.all([firstWriter.load(), secondWriter.load()]);
    const results = await Promise.allSettled([
      firstWriter.update((state) => { state.objective = "concurrent writer one"; }),
      secondWriter.update((state) => { state.objective = "concurrent writer two"; }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const conflict = results.find((result) => result.status === "rejected");
    assert.equal(conflict.reason.code, "STATE_STORE_CONFLICT");
    assert.equal(conflict.reason.status, 409);

    const afterRace = new PostgresStateStore(searchPathUrl.toString(), { pool });
    const winningState = await afterRace.load();
    assert.ok(["concurrent writer one", "concurrent writer two"].includes(winningState.objective));
    assert.equal(winningState.mcpOAuth, oauthEnvelope);

    const failingPool = new Pool({
      connectionString: searchPathUrl.toString(),
      max: 1,
      connectionTimeoutMillis: 1_000,
    });
    const failingStore = new PostgresStateStore(searchPathUrl.toString(), { pool: failingPool });
    try {
      await failingStore.load();
      const beforeFailure = failingStore.snapshot();
      await failingPool.end();
      await assert.rejects(
        () => failingStore.update((state) => { state.objective = "must not be acknowledged"; }),
        (error) => error.code === "STATE_STORE_UNAVAILABLE" && error.status === 503,
      );
      assert.deepEqual(failingStore.snapshot(), beforeFailure);
    } finally {
      await failingPool.end().catch(() => {});
    }

    const unavailableUrl = new URL(testDatabaseUrl);
    unavailableUrl.port = "1";
    const unavailablePool = new Pool({
      connectionString: unavailableUrl.toString(),
      max: 1,
      connectionTimeoutMillis: 200,
    });
    const connectionFailureStore = new PostgresStateStore(unavailableUrl.toString(), { pool: unavailablePool });
    try {
      await assert.rejects(
        () => connectionFailureStore.load(),
        (error) => error.code === "STATE_STORE_UNAVAILABLE" && error.status === 503,
      );
    } finally {
      await unavailablePool.end().catch(() => {});
    }
  } finally {
    if (store) {
      await pool.query("DELETE FROM public.office_state WHERE id = 1").catch(() => {});
    }
    await pool.end();
  }
});
