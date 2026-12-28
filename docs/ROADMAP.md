# Implementation status

## Implemented in this MVP

- Node.js coordinator with JSON-file persistence and an authenticated API.
- Manager plans up to 20 tasks. Specialized agents run one at a time in dependency order.
- Tester reviews each task; one bounded correction is requested before surfacing unresolved issues.
- Final review, event history, dashboard, SSE updates, and human approval queue for proposed MCP tool calls.
- Generic RusStudio Streamable HTTP MCP bearer-token client.
- Interactive RusStudio cloud-relay OAuth authorization-code/PKCE pairing, issuer validation, token refresh, and AES-256-GCM encrypted token persistence.
- Native Android WebView wrapper that connects to an HTTPS deployment; API/model secrets are not bundled in the APK.
- Docker deployment skeleton and GitHub Actions debug-APK build.

## Not yet complete

- Automated web search for the researcher role. It explicitly does not fabricate web citations.
- Writing generated artifacts into a local project folder, desktop Rustudio test automation, a signed production APK, and managed cloud hosting.
- Multi-user accounts, rate limits, job cancellation/resume, and database-backed scaling.

## Safe operating envelope

- MCP writes are only proposals until individually approved in the dashboard.
- RusStudio's own MCP tool-group settings and confirmations remain authoritative.
- The app wrapper accepts HTTPS servers only. Keep the coordinator behind TLS, set a long random `APP_ACCESS_TOKEN`, and store `LLM_API_KEY` only as a server secret.
- Agent runs are bounded to 20 planned tasks, one worker at a time, and at most one repair attempt per task.

## Next steps

1. Deploy the coordinator behind TLS, set the API/model/encryption secrets, and configure the APK with that URL.
2. Generate and install a debug APK; connect it to the coordinator and complete RusStudio's OAuth consent.
3. Test read-only MCP calls, then enable approved edit/play tools in RusStudio and validate a small sample project before broader use.
