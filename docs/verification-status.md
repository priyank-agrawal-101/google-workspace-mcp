# Verification status — 12 December 2026

The local implementation is complete; Release 1 external acceptance is still pending. Do not interpret mocked API tests as live Google proof.

## Verified

- Node.js 22.23.3/macOS arm64; exact dependencies and npm lockfile.
- Type checking, linting, build and all 82 offline tests (six test files), including a clean temporary installation using `npm ci`.
- Real official MCP client/subprocess discovery, previews, structured tool errors, protocol-only stdout and parent-disconnect shutdown.
- Unicode MIME/validation, exact URL/tab/append preparation and policy controls.
- HTTP-mocked Gmail/Docs endpoints, bearer authorization, no write retries, bounded safe-read retries and metadata filtering.
- SQLite replay/conflicts, cross-connection recovery/fencing, uncertain-result handling and six-process send-cap enforcement.
- Auth refresh/scopes/redaction and actual local loopback callback tests using fake codes.
- macOS OS-keyring temporary non-secret save/read/delete, with cleanup.
- Supplied Desktop OAuth client-file configuration validated locally without consent, token exchange or Google API calls.
- User completed browser consent; `google_auth_status` through a real MCP client reports `connected: true`, `validation: validated`, compose/Docs scopes granted, and no missing scopes. Global dry run remains true; Docs append remains disabled.
- One user-approved Google Docs append passed through the real MCP server. A before/after Google API read verified the exact 50-character insertion and preservation of all existing text. Only the target document was enabled in a temporary process; local `.env` remained unchanged. This was an approved manual check, not the dedicated-account suite.
- Official client configuration documentation and non-persistent Codex CLI config parsing.

## Pending external acceptance

- Real expired-token refresh and disconnect against the chosen account (browser consent and current-token validation have passed).
- Dedicated test-account confirmation; only the test recipient has been provided.
- Dedicated-account targets and approvals for the remaining email actions.
- One real Gmail draft and one approved send (Docs metadata lookup and append/preservation proof have passed).
- Interactive tool invocation in an actual agent host. The standard SDK client has been tested; agent-host UI has not.
- Linux/Windows execution and credential backends.

One approved test document append has been performed and verified. No live email or Gmail draft has been created. The local `.env` keeps `DRY_RUN=true`; Gmail feature gates are enabled for authorization, while Docs append remains disabled. Live test flags are false.

See [live-testing.md](live-testing.md) for the exact proposed payloads and [client-setup.md](client-setup.md) for the host check. HTTP/REST, attachments, formatting, packaging/publication and enterprise accounts remain deferred per the authoritative specification.
