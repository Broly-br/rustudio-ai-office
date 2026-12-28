import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { PostgresStateStore } from "../src/postgres-store.mjs";

async function main() {
  const config = loadConfig();
  if (!config.databaseUrl) {
    throw new Error("Set DATABASE_URL before importing JSON state.");
  }
  if (process.argv.length > 3) {
    throw new Error("Usage: node scripts/migrate-json-to-postgres.mjs [state-file]");
  }

  const source = resolve(process.argv[2] ?? config.dataFile);
  const state = JSON.parse(await readFile(source, "utf8"));
  const store = new PostgresStateStore(config.databaseUrl);
  try {
    const result = await store.importState(state);
    console.log(result === "imported"
      ? "JSON state imported into PostgreSQL."
      : "This JSON state is already present in PostgreSQL; no changes made.");
  } finally {
    await store.close();
  }
}

main().catch((error) => {
  console.error(error.message || "JSON state migration failed.");
  process.exitCode = 1;
});
