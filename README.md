# RusStudio AI Office

Mobile-first companion dashboard and agent coordinator for RusStudio Roblox projects.

## What this MVP does

- Accepts a game objective and asks a configured OpenAI-compatible model for a task plan.
- Runs role-focused agents (Luau, map building, UI, gameplay, testing, research) in a bounded queue.
- Persists tasks, artifacts, approvals, and activity history to local JSON or, when configured, PostgreSQL.
- Accepts up to five small text/code attachments as private project context for the agents.
- Keeps reviewed agent outputs in a versioned project workspace, where later agents can read and revise existing files.
- Serves a responsive office dashboard and a live event stream.
- Can inspect/call a configured RusStudio Streamable HTTP MCP endpoint. Agents receive the authorized tool list, and every proposed MCP action requires explicit approval before execution.

Agents cannot publish, change live Team Create projects, or execute MCP writes without your approval. The RusStudio app must also have its own relevant MCP tool groups enabled. Research currently uses the configured model's knowledge; web search is not enabled.

The objective form accepts up to five text/code files (`.lua`, `.luau`, `.txt`, `.md`, `.json`, `.xml`, `.rbxlx`, `.rbxmx`, `.csv`, `.yaml`, `.yml`, `.toml`), up to 32 KB each and 96 KB total. File contents are stored with the project state and sent to the configured AI provider as context. Clear the project to remove them. Images and binary `.rbxl` files are not supported.

Reviewed agent outputs become workspace files. The workspace holds at most 50 files and 100 prior revisions; files can be previewed and downloaded from the dashboard. They are stored by the coordinator, not directly in RusStudio, and are not applied to a live game automatically. The coordinator currently has one active project: starting a new objective replaces the previous project's tasks, files, attachments, and history.

## Run the coordinator

Requirements: Node.js 20+.

```sh
export APP_ACCESS_TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))')"
export LLM_API_KEY="your-provider-key"
export LLM_MODEL="your-model"
export PUBLIC_BASE_URL="https://your-office.example"
export MCP_OAUTH_ENCRYPTION_KEY="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
# Optional; default is https://api.openai.com/v1
export LLM_BASE_URL="https://api.openai.com/v1"
# For local development, bind only to localhost on port 8787.
export HOST=127.0.0.1
export PORT=8787
npm start
```

Open `http://localhost:8787`. The dashboard asks for `APP_ACCESS_TOKEN`; the LLM key stays on the server. In hosted environments the server defaults to `0.0.0.0` and port `10000`, and honors the platform-provided `PORT`. To use from the phone, deploy the coordinator behind HTTPS and keep the access token private.

### Deploy the coordinator

Copy `.env.example` to `.env`, replace every placeholder, and generate the two random values with the commands above. Keep `.env` private and out of Git. Then run:

```sh
docker compose up --build -d
```

The app listens on `0.0.0.0` inside the container. Docker Compose publishes it only on `127.0.0.1:8787`; put it behind a TLS reverse proxy and set `PUBLIC_BASE_URL` to that HTTPS origin. On Render, the app uses the platform-provided `PORT`. JSON is the local-development default; a persistent disk at `/app/data` is required if JSON is used in a hosted service. Set `DATABASE_URL` to use PostgreSQL instead, which keeps state outside the Render filesystem. The APK refuses non-HTTPS server addresses. No hosting provider or LLM subscription is bundled.

### PostgreSQL persistence

The coordinator selects PostgreSQL only when `DATABASE_URL` is set; otherwise it continues to use `DATA_FILE` (local JSON). A PostgreSQL connection failure is reported as an error and never triggers a fallback to JSON. The coordinator stores the compatible state in the explicitly qualified `public.office_state` table as one JSONB row; it does not use or modify `neon_auth`. It is intended for a single coordinator instance; multiple instances detect stale writes and reject them rather than overwrite newer state.

For Neon, create a PostgreSQL project and copy its pooled connection URL from the dashboard. Add it as the secret `DATABASE_URL` in the hosting service and retain TLS parameters such as `sslmode=require` from the provider's URL. Never commit or share the connection URL. The existing `MCP_OAUTH_ENCRYPTION_KEY` must remain unchanged: OAuth tokens are still encrypted with AES-256-GCM in the saved state, and PostgreSQL does not store the encryption key.

To migrate an available JSON state file, first stop project writes and make a protected backup. With `DATABASE_URL` set in the shell, run:

```sh
node scripts/migrate-json-to-postgres.mjs /path/to/state.json
```

The importer normalizes legacy workspace fields, imports into an empty `public.office_state` table or the untouched initial row, is safe to repeat for the same state, and refuses to replace different data. It does not print project contents or OAuth tokens. If the coordinator has already started against an empty database, stop writes, import, and restart it so its in-memory snapshot reloads. If the JSON file is already lost from an ephemeral host, this importer cannot recover it. In local development, leave `DATABASE_URL` unset to keep using JSON.

PostgreSQL adapter integration tests are opt-in and require a disposable local PostgreSQL 18 database named `rustudio_test`; set `TEST_DATABASE_URL` to a loopback connection only. The test runner rejects non-loopback hosts and database names other than `rustudio_test`, and never uses `DATABASE_URL`. One local-only test creates `public.office_state` and removes its fixture row afterwards; it refuses to run against a Neon hostname.

```sh
docker run --rm -d --name rustudio-ai-office-pg18-test \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_DB=rustudio_test \
  -p 127.0.0.1:55432:5432 postgres:18-alpine
# Wait until the local container reports ready, then:
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/rustudio_test npm test
docker stop rustudio-ai-office-pg18-test
```

### RusStudio MCP

In the dashboard, paste the URL copied from **RusStudio → MCP → General** and choose **Conectar por OAuth**. Approve the connection in RusStudio. The coordinator uses PKCE, validates the relay issuer, renews tokens, and encrypts the saved OAuth credentials with `MCP_OAUTH_ENCRYPTION_KEY`. `PUBLIC_BASE_URL` must be the coordinator's public HTTPS origin so the OAuth callback can reach it. A static bearer token can alternatively be configured with `RUSTUDIO_MCP_URL` and `RUSTUDIO_MCP_TOKEN`. Disconnecting clears the coordinator's saved token; revoke the app in RusStudio's MCP client list to revoke relay access too. Do not expose a local MCP endpoint to the public internet.

## Development

```sh
npm test
npm start
```

The Android wrapper source and Docker deployment skeleton are included. GitHub Actions builds a debug APK named `rustudio-ai-office-v<version>.apk` using the version in `android/app/build.gradle`; the current package is `rustudio-ai-office-v0.3.0.apk`. See [docs/ROADMAP.md](docs/ROADMAP.md) for remaining production work and limitations.
