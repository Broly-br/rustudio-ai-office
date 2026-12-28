# Implementation status

## Implemented in this MVP

- Node.js coordinator with JSON-file persistence and an authenticated API.
- Manager plans up to 20 tasks. Specialized agents run one at a time in dependency order.
- Tester reviews each task; one bounded correction is requested before surfacing unresolved issues.
- Final review, event history, dashboard, SSE updates, and human approval queue for proposed MCP tool calls.
- A coordinator-side project workspace: reviewed agent files are path-validated, versioned, visible/downloadable in the dashboard, and supplied as bounded context to later agents.
- Mobile text/code attachments with file-count and size limits; attachment contents are passed to the configured model as untrusted project reference material.
- Generic RusStudio Streamable HTTP MCP bearer-token client.
- Interactive RusStudio cloud-relay OAuth authorization-code/PKCE pairing, issuer validation, token refresh, and AES-256-GCM encrypted token persistence.
- Optional PostgreSQL JSONB persistence selected with `DATABASE_URL`, optimistic revision checks for stale writers, and an idempotent JSON import command. JSON remains the local-development default.
- Native Android WebView wrapper that connects to an HTTPS deployment and opens the Android file picker; API/model secrets are not bundled in the APK.
- Docker deployment skeleton and GitHub Actions build that names APKs with the current app version.

## Not yet complete

- Automated web search for the researcher role. It explicitly does not fabricate web citations.
- A dedicated RusStudio project-files adapter. MCP exposes only the tools available in the user's session; file writes and play/test operations must be mapped to confirmed tool schemas and remain approval-gated.
- Automated gameplay testing through RusStudio MCP; reviewers currently inspect generated text and do not claim to run the game.
- Multiple named projects, cross-project memory, workspace branching/rollback, job cancellation/resume, and multi-user accounts.
- A signed production APK and automatic managed hosting.

## Safe operating envelope

- MCP writes are only proposals until individually approved in the dashboard.
- RusStudio's own MCP tool-group settings and confirmations remain authoritative.
- The app wrapper accepts HTTPS servers only. Keep the coordinator behind TLS, set a long random `APP_ACCESS_TOKEN`, and store `LLM_API_KEY` only as a server secret.
- Agent runs are bounded to 20 planned tasks, one worker at a time, and at most one repair attempt per task.
- Workspace files remain in the coordinator's JSON or PostgreSQL state; they are not live RusStudio files. A new objective replaces the current project's data. If JSON is used on Render, mount persistent storage at `/app/data`.
- Attachments are limited to five text/code files, 32 KB each and 96 KB total. Generated workspace files are limited to 50 current paths and 100 retained previous revisions.
- Agents receive the 12 most recently changed workspace files, with at most 4,000 characters of content per file, to bound model prompts.

## Next steps

1. Connect the workspace workflow to specific RusStudio MCP file tools only after discovering and validating their schemas; keep every write behind human approval.
2. Add authenticated MCP-based read/play/test execution and report actual tool results separately from model review.
3. Add real web search with source URLs and retrieval timestamps for the researcher, without fabricating citations.
4. Introduce named project records and resume-safe jobs before scaling beyond one active project.
5. Add task cancellation/resume, per-agent decision notes, and more detailed Android progress controls.
6. Produce a signed release APK and verify the full Render/RusStudio integration against a deployed project with user-approved credentials.
