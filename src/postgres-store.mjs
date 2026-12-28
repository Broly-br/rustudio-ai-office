import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";
import { createInitialState, normalizeState } from "./store.mjs";

const TABLE = "public.office_state";
const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS ${TABLE} (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    payload JSONB NOT NULL,
    revision BIGINT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
  )
`;
const SELECT_STATE = `SELECT payload, revision FROM ${TABLE} WHERE id = 1`;

function decodePayload(payload) {
  return normalizeState(typeof payload === "string" ? JSON.parse(payload) : payload);
}

function storageError(cause) {
  const error = new Error("PostgreSQL state storage is unavailable; no state change was acknowledged.", { cause });
  error.code = "STATE_STORE_UNAVAILABLE";
  error.status = 503;
  return error;
}

function importConflict() {
  const error = new Error("PostgreSQL already contains different project data; import was not applied.");
  error.code = "STATE_IMPORT_CONFLICT";
  error.status = 409;
  return error;
}

function isFreshEmptyState(state, revision) {
  if (Number(revision) !== 0) return false;
  const expected = createInitialState();
  const actual = structuredClone(state);
  delete expected.updatedAt;
  delete actual.updatedAt;
  return isDeepStrictEqual(actual, expected);
}

export class PostgresStateStore {
  #pool;
  #ownsPool;
  #state = createInitialState();
  #revision = null;
  #writeQueue = Promise.resolve();

  constructor(databaseUrl, { pool } = {}) {
    if (typeof databaseUrl !== "string" || !databaseUrl.trim()) {
      throw new Error("DATABASE_URL is required for PostgreSQL state storage.");
    }
    let parsed;
    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new Error("DATABASE_URL must be a PostgreSQL connection URL.");
    }
    if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
      throw new Error("DATABASE_URL must use the postgres or postgresql scheme.");
    }

    this.#ownsPool = !pool;
    if (pool) {
      this.#pool = pool;
    } else {
      const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);
      const isLocal = localHosts.has(parsed.hostname);
      const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase();
      if (!isLocal && ["allow", "disable", "prefer"].includes(sslMode)) {
        throw new Error("DATABASE_URL must require TLS for remote PostgreSQL servers.");
      }
      const connectionUrl = new URL(databaseUrl);
      for (const parameter of ["sslmode", "sslrootcert", "sslcert", "sslkey"]) {
        connectionUrl.searchParams.delete(parameter);
      }
      this.#pool = new pg.Pool({
        connectionString: connectionUrl.toString(),
        max: 3,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
        keepAlive: true,
        ...(!isLocal ? { ssl: { rejectUnauthorized: true } } : {}),
      });
    }
  }

  async load() {
    await this.#ensureSchema();
    try {
      await this.#pool.query(
        `INSERT INTO ${TABLE} (id, payload, revision, updated_at)
         VALUES (1, $1::jsonb, 0, NOW())
         ON CONFLICT (id) DO NOTHING`,
        [JSON.stringify(createInitialState())],
      );
      const { rows } = await this.#pool.query(SELECT_STATE);
      if (!rows[0]) throw new Error("Project state row was not created.");
      this.#state = decodePayload(rows[0].payload);
      this.#revision = Number(rows[0].revision);
      if (!Number.isSafeInteger(this.#revision) || this.#revision < 0) {
        throw new Error("Project state revision is invalid.");
      }
      return this.snapshot();
    } catch (error) {
      if (error.code === "STATE_STORE_UNAVAILABLE") throw error;
      throw storageError(error);
    }
  }

  snapshot() {
    return structuredClone(this.#state);
  }

  async update(mutator) {
    return this.#enqueue(async () => {
      const draft = structuredClone(this.#state);
      const result = mutator(draft);
      draft.updatedAt = new Date().toISOString();
      await this.#persist(draft);
      this.#state = draft;
      return structuredClone(result);
    });
  }

  async reset() {
    await this.update((state) => {
      const reset = createInitialState();
      reset.mcpOAuth = state.mcpOAuth;
      reset.mcpOAuthClientId = state.mcpOAuthClientId;
      reset.mcpOAuthRedirectUri = state.mcpOAuthRedirectUri;
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, reset);
    });
    return this.snapshot();
  }

  async addEvent(event) {
    return this.update((state) => {
      const saved = { id: randomUUID(), at: new Date().toISOString(), ...event };
      state.events.push(saved);
      state.currentAgent = saved.agent;
      if (state.events.length > 500) state.events.splice(0, state.events.length - 500);
      return saved;
    });
  }

  async importState(state) {
    const normalized = normalizeState(structuredClone(state));
    await this.#ensureSchema();
    let client;
    try {
      client = await this.#pool.connect();
    } catch (error) {
      throw storageError(error);
    }

    try {
      await client.query("BEGIN");
      await client.query(`LOCK TABLE ${TABLE} IN EXCLUSIVE MODE`);
      const { rows } = await client.query(`${SELECT_STATE} FOR UPDATE`);
      if (rows[0]) {
        const existing = decodePayload(rows[0].payload);
        if (isDeepStrictEqual(existing, normalized)) {
          await client.query("COMMIT");
          return "already-imported";
        }
        if (!isFreshEmptyState(existing, rows[0].revision)) throw importConflict();
        const inserted = await client.query(
          `UPDATE ${TABLE}
           SET payload = $1::jsonb, revision = 1, updated_at = NOW()
           WHERE id = 1 AND revision = 0
           RETURNING revision`,
          [JSON.stringify(normalized)],
        );
        if (!inserted.rows[0]) throw importConflict();
        await client.query("COMMIT");
        return "imported";
      }
      await client.query(
        `INSERT INTO ${TABLE} (id, payload, revision, updated_at)
         VALUES (1, $1::jsonb, 1, NOW())`,
        [JSON.stringify(normalized)],
      );
      await client.query("COMMIT");
      return "imported";
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original migration error.
      }
      if (error.code === "STATE_IMPORT_CONFLICT") throw error;
      if (error.code === "STATE_STORE_UNAVAILABLE") throw error;
      throw storageError(error);
    } finally {
      client.release();
    }
  }

  async close() {
    if (this.#ownsPool) await this.#pool.end();
  }

  #enqueue(operation) {
    const write = this.#writeQueue.then(operation);
    this.#writeQueue = write.catch(() => {});
    return write;
  }

  async #ensureSchema() {
    try {
      await this.#pool.query(CREATE_TABLE);
    } catch (error) {
      throw storageError(error);
    }
  }

  async #persist(state) {
    if (this.#revision === null) {
      throw new Error("PostgreSQL state store must be loaded before it can be updated.");
    }
    let result;
    try {
      result = await this.#pool.query(
        `UPDATE ${TABLE}
         SET payload = $1::jsonb, revision = revision + 1, updated_at = NOW()
         WHERE id = 1 AND revision = $2
         RETURNING revision`,
        [JSON.stringify(state), this.#revision],
      );
    } catch (error) {
      throw storageError(error);
    }
    if (!result.rows[0]) {
      const error = new Error("Project state changed in another server instance. Restart the coordinator to load the latest state.");
      error.code = "STATE_STORE_CONFLICT";
      error.status = 409;
      throw error;
    }
    this.#revision = Number(result.rows[0].revision);
  }
}
