# RusStudio AI Office

Mobile-first companion dashboard and agent coordinator for RusStudio Roblox projects.

## What this MVP does

- Accepts a game objective and asks a configured OpenAI-compatible model for a task plan.
- Runs role-focused agents (Luau, map building, UI, gameplay, testing, research) in a bounded queue.
- Persists tasks, artifacts, approvals, and an activity log to a local JSON file.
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

The app listens on `0.0.0.0` inside the container. Docker Compose publishes it only on `127.0.0.1:8787`; put it behind a TLS reverse proxy and set `PUBLIC_BASE_URL` to that HTTPS origin. On Render, the app uses the platform-provided `PORT`. Attach a persistent disk at `/app/data` on Render so the JSON state, attachments, and workspace survive instance replacement. The APK refuses non-HTTPS server addresses. No hosting provider or LLM subscription is bundled.

### RusStudio MCP

In the dashboard, paste the URL copied from **RusStudio → MCP → General** and choose **Conectar por OAuth**. Approve the connection in RusStudio. The coordinator uses PKCE, validates the relay issuer, renews tokens, and encrypts the saved OAuth credentials with `MCP_OAUTH_ENCRYPTION_KEY`. `PUBLIC_BASE_URL` must be the coordinator's public HTTPS origin so the OAuth callback can reach it. A static bearer token can alternatively be configured with `RUSTUDIO_MCP_URL` and `RUSTUDIO_MCP_TOKEN`. Disconnecting clears the coordinator's saved token; revoke the app in RusStudio's MCP client list to revoke relay access too. Do not expose a local MCP endpoint to the public internet.

## Development

```sh
npm test
npm start
```

The Android wrapper source and Docker deployment skeleton are included. GitHub Actions builds a debug APK named `rustudio-ai-office-v<version>.apk` using the version in `android/app/build.gradle`; the current package is `rustudio-ai-office-v0.3.0.apk`. See [docs/ROADMAP.md](docs/ROADMAP.md) for remaining production work and limitations.
