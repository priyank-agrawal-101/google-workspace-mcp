# Google Workspace MCP

A local TypeScript MCP server for learning and using Google Workspace actions from an MCP-compatible host. It exposes ten tools with the same contracts across clients:

| Tool | Behavior |
|---|---|
| `google_auth_status` | Validated account/scope status and local safety settings; never credentials. |
| `gmail_create_draft` | Preview or create a Gmail draft without delivering it. |
| `gmail_send_email` | Preview or explicitly approved email delivery. |
| `gmail_send_draft` | Send a recorded draft ID with exact approved content and durable duplicate protection. |
| `gmail_get_operation_status` | Read account-scoped draft/create/send operation state and confirmed references. |
| `google_docs_get_document_info` | Document title, URL, revision and tab metadata; no body. |
| `google_docs_append_text` | Preview or explicitly approved append to an existing document. |
| `google_docs_create_document` | Preview or create an empty Doc with an exact allowed title and stable key. |
| `google_docs_read_document` | Bounded paragraph body/revision readback for allowed or confirmed server-created Docs. |
| `google_docs_replace_text` | Destructive plain-body replacement guarded by the reviewed revision and stable key. |

The model's host connects to this server. The server does not call a model or need model-provider API keys. It supports local MCP `stdio` and authenticated Streamable HTTP for Railway. REST, attachments and formatting remain deferred.

See [weekly publication](docs/weekly-publication.md) for v0.2.0 contracts, rollout and remaining manual verification.

See [saved drafts](docs/saved-drafts.md) for the essential send/status contracts and recovery limits.

## Quick offline start

Use Node.js **22.23.3** (the verified runtime) and npm. Later compatible LTS versions may work but are not platform-tested here.

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run demo
```

The demo launches a real MCP subprocess, discovers ten tools and calls email/draft/append previews. It needs no Google setup and forces `DRY_RUN=true`. Normal tests use mocks, temporary SQLite databases and local callback sockets; they never contact Google. Restricted execution environments need permission to bind loopback sockets for OAuth callback tests.

For a fresh checkout, copy `.env.example` to `.env` and set only what you need. Keep your OAuth configuration and real test recipients local. Do not commit `.env` or Google credentials.

To launch from an MCP host after building, use **`node /absolute/path/to/dist/index.js`**. Point `ENV_FILE` to this project's absolute `.env` path. `npm start` works in a terminal, but npm's startup banner can interfere with MCP stdout when a host launches it directly.

## Connect an MCP host

See [client setup](docs/client-setup.md) and [examples](examples/). Replace placeholder paths and use a Node executable visible to the host. Keep the host's approval controls enabled.

For Codex, add this to your chosen configuration manually:

```toml
[mcp_servers.google-workspace-learning]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/mcp-server-learning/dist/index.js"]
tool_timeout_sec = 60

[mcp_servers.google-workspace-learning.env]
ENV_FILE = "/absolute/path/to/mcp-server-learning/.env"
```

Restart/reconnect the host, list the tools, then request a dry-run email. Current configuration syntax was checked against official documentation. A standard SDK client/subprocess was exercised; Codex CLI configuration parsing was verified. An interactive agent-host tool call remains a user-side check.

## Google setup

1. Create/select a Google Cloud project and enable **Gmail API** and **Google Docs API**.
2. Configure the Google Auth Platform consent screen and add your account as a test user where applicable. Workspace administrator policy may restrict consent.
3. Create OAuth credentials of type **Desktop app**. Keep the downloaded JSON outside the repository.
4. Set `GOOGLE_CLIENT_SECRET_FILE=/absolute/path/to/client_secret.json` in `.env`. Alternatively set the client ID and client secret locally. The code accepts Desktop (`installed`) files, not Web application (`web`) files.
5. Keep `DRY_RUN=true`. To authorize Gmail capabilities, set `GMAIL_DRAFT_ENABLED=true` and/or `EMAIL_SEND_ENABLED=true` before consent. These flags select Gmail scopes; global dry run still blocks writes. Docs metadata access always needs the Docs scope.
6. Run `npm run check:keyring` to verify OS secure storage, then `npm run auth` and complete browser consent. Default callback: `http://127.0.0.1:53682/oauth2callback`. Installed-app OAuth uses a loopback listener; this is not an HTTP MCP server. If changing the port, update `GOOGLE_REDIRECT_URI` consistently.
7. Reconnect the host and call `google_auth_status`. Never paste tokens into the assistant.

| Capability | Scope |
|---|---|
| Send-only Gmail | `https://www.googleapis.com/auth/gmail.send` |
| Drafts, also sufficient for sending | `https://www.googleapis.com/auth/gmail.compose` |
| Docs metadata and append | `https://www.googleapis.com/auth/documents` |

The compose scope is broader than send-only; the Docs scope allows broader document editing than the server exposes. Allowlists limit this server's behavior, not Google's token permissions. The server does not request full-mailbox access. New capabilities/scopes may need another consent flow. Gmail compose can impose additional restricted-scope verification obligations; consult Google's distribution rules before sharing an app. External testing-mode refresh tokens commonly expire after seven days for these scopes. Google verification and administrator restrictions may add setup time.

Tokens are stored in the OS credential store (`google-workspace-mcp`, configurable account label), refreshed and saved there. No plaintext token fallback exists. macOS keychain save/read/delete was verified. Linux needs a supported Secret Service/keyring environment; Windows uses its credential backend. Linux/Windows runtime behavior remains untested. Separate processes can refresh the same credential; the keyring atomically stores the last valid refresh record. Do not run auth/disconnect while another server is executing live actions; reconnect hosts after changing accounts/scopes.

Disconnect with `npm run disconnect`. It attempts Google revocation and removes local credentials. If revocation cannot be confirmed, also remove the application's access in your Google Account. Operational idempotency records remain; a new authorization gets a new account namespace.

## Enable an exact live action

For Railway, first follow the cloud setup below. Local and cloud writes share the same confirmation and target policies.

Start with a dedicated test account and disposable document. Review the target and exact payload first.

1. Add exact recipients to `EMAIL_ALLOWED_RECIPIENT_ADDRESSES`, or exact domains to `EMAIL_ALLOWED_RECIPIENT_DOMAINS`. Every `to`, `cc` and `bcc` address must match. No wildcards or suffix matching.
2. Add the normalized document ID to `DOCS_ALLOWED_DOCUMENT_IDS` for append.
3. Enable only the relevant capability: `GMAIL_DRAFT_ENABLED`, `EMAIL_SEND_ENABLED` or `DOCS_APPEND_ENABLED`.
4. Set `DRY_RUN=false` and reconnect the server. A per-call `dry_run=true` still previews.
5. After user authorization, call with `confirm_create_draft`, `confirm_send` or `confirm_append` set to `true`. Provide a stable `idempotency_key` for this exact action.

Empty allowlists deny live actions. Drafts require recipient restrictions too. Missing/false confirmation blocks live calls. A boolean is not proof of human approval; the host must obtain approval for the final action. Previews may show caller-supplied content, but logs never include it.

Example preview:

```json
{
  "to": ["test@example.com"],
  "subject": "Learning MCP",
  "body": "Hello from our first server.",
  "dry_run": true
}
```

Append uses exact separator prefixes: `none` = zero, `newline` = one, `blank_line` = two newlines (default). Existing content is never inspected to adjust the separator, replaced or reformatted. Omitted `tab_id` targets the first document tab; an explicit invalid tab is rejected. The API inserts before the segment's final newline. Character count means Unicode code points in the exact inserted text, including the separator. Revision control rejects intervening edits; the reported metadata revision belongs to the lookup, not a claimed post-append revision.

## Configuration

All settings and defaults are in [.env.example](.env.example) and [the specification](docs/problemStatement.md). Booleans accept only `true`/`false`; invalid config fails safely on stderr. Optional storage paths must be absolute and should identify a private local directory.

The default SQLite database is under:

- macOS: `~/Library/Application Support/google-workspace-mcp/operations.sqlite`
- Linux: `$XDG_DATA_HOME/google-workspace-mcp/operations.sqlite`, or `~/.local/share/...`
- Windows: `%LOCALAPPDATA%\google-workspace-mcp\operations.sqlite`

SQLite opens only for live writes. Use a private local filesystem, not a shared network drive. It stores operation IDs, hashes and safe outcomes, never tokens or email/document bodies. Data is retained indefinitely in Release 1, including unresolved operations. Manual deletion removes duplicate protection; do not delete unresolved records to retry a write. Protect metadata and hashes as private data. Unix files use restricted permissions; Windows relies on the user's private application-data ACLs.

Default limits: 20 recipients, 20 send reservations per rolling hour, 998 subject UTF-8 bytes, 100000 body UTF-8 bytes, 20000 inserted Unicode code points, and a 15000 ms Google request deadline. Default log level is `info`; use `error` or `silent` if needed.

## Duplicate protection and failures

Same account/tool/key and semantic payload returns a saved success without another write. Changed payload conflicts. Concurrent claims and send reservations are coordinated in SQLite across server processes. Replays still enforce current policy and authorization, and consume no extra quota.

If Google might have accepted a request after a timeout, crash or local save failure, the result is `OUTCOME_UNKNOWN`. Inspect Gmail or the document; the server will not automatically repeat it. Unknown sends remain counted conservatively for the send window. Keys with definitive failures return the recorded failure; after correction and renewed authorization, use a new key for a new attempt. Without a stable key, separate calls cannot be deduplicated.

Safe reads have at most two bounded retries. Writes have zero automatic retries and use a pre-refreshed static bearer header to avoid the OAuth client's implicit request replay. A transport/server error must not be treated as evidence that a write failed.

## Verification and troubleshooting

Run `npm test` for offline unit/component, SQLite concurrency/restart, HTTP-mocked Google and real MCP subprocess tests. Run `npm run test:live` only after reviewing [live testing](docs/live-testing.md); it is disabled by default and separate from builds/install/start.

| Symptom | Action |
|---|---|
| `AUTH_REQUIRED` / `AUTH_EXPIRED` | Check Desktop OAuth config/keyring, test-user status, then authorize again. |
| `INSUFFICIENT_SCOPE` | Enable the intended capability before re-consent. |
| `SEND_DISABLED` / `DRAFT_DISABLED` / `APPEND_DISABLED` | Review local feature gates; do not bypass approval. |
| `POLICY_DENIED` | Configure exact allowed targets. |
| `CONFIRMATION_REQUIRED` | Review the final action with the user, then supply the correct flag. |
| `CONFLICT` | Inspect key/payload, an in-progress request, or document revision; do not blindly repeat. |
| `RATE_LIMITED` | Wait for local/Google allowance; check retry guidance. |
| `OUTCOME_UNKNOWN` | Verify the external result before any new action. |
| Host cannot launch Node | Use an absolute Node executable and entrypoint path. |
| Protocol parse error | Launch Node directly and keep stdout exclusively MCP. |
| Keyring unavailable | Unlock/install the OS backend; offline previews remain available. |

## Project documents

- [Problem statement](docs/problemStatement.md)
- [Architecture](docs/architecture.md)
- [Implementation plan](docs/implementation-plan.md)
- [Railway deployment plan](docs/deployment-plan.md)
- [Dependency decisions](docs/dependency-decisions.md)
- [Security](docs/security.md)
- [Learning checkpoints](docs/learning-checkpoints.md)
- [Verification status](docs/verification-status.md)

Local and HTTP implementation checks are complete. Railway/managed-issuer setup, container execution in the target environment, and an interactive host demonstration remain external validation steps; see the verification status for current evidence.

## Railway setup

For our first single-backend deployment, use `MCP_AUTH_MODE=bearer`. Auth0 is not required in this mode. External setup needs the service domain, independent backend/operator tokens, a credential-encryption key and a volume. The managed-issuer OAuth mode remains available for broader client compatibility. See [deployment-plan.md](docs/deployment-plan.md) and [the Railway variable template](examples/railway.env.example).

1. Build/test the Docker image or use the included GitHub CI workflow. Docker Desktop/Engine is required locally; the VS Code Docker extension alone is not an engine. Connect the deployment branch to Railway and generate its public domain.
2. Set `MCP_AUTH_MODE=bearer`, a random 32-byte base64url `MCP_BEARER_TOKEN`, and a different `MCP_ADMIN_TOKEN` for credential provisioning. Keep the tokens in private runtime variables. No issuer or OAuth client-ID settings are required in bearer mode.
3. Keep `MCP_BEARER_SCOPES=mcp:read` initially. Add `mcp:write:docs` or `mcp:write:gmail` only when the trusted backend needs that capability. The separate admin token has only credential-provisioning permission and cannot call MCP tools.
4. Mount a persistent volume at `/data`, use one replica and set the runtime variables. Keep `DRY_RUN=true` and draft/send/append gates false. Generate a random 32-byte base64 encryption key using a trusted secret tool; store it in Railway variables, not Git or chat.
5. Use `RAILWAY_RUN_UID=0` for the container entrypoint to initialize the root-owned volume; it then drops to the `node` user before starting the application. `/readyz` is the healthcheck, and the server uses Railway's injected `PORT`.
6. Run `npm run verify:remote` locally with `MCP_REMOTE_URL` and `MCP_BEARER_TOKEN` in a private environment file. It checks unauthorized denial, ten-tool discovery and an offline preview without sending email. OAuth mode alternatively accepts a short-lived `MCP_ACCESS_TOKEN`.
7. Temporarily enable `CREDENTIAL_PROVISIONING_ENABLED=true` on Railway with all write gates off. Run the provisioning command below, disable provisioning, then reconnect.
8. Set `VERIFY_GOOGLE_AUTH=true` for an optional protected account-status check. Enable live capabilities only for separately approved exact targets/content.

The cloud store uses AES-256-GCM and atomic encrypted-file updates. The key is outside the volume; SQLite and encrypted credentials persist under `/data`. The Google client ID/secret must match the locally authorized Desktop client. No public Google OAuth callback or plaintext token environment fallback is provided.

### Provision existing local authorization

Create an ignored local `.env.provision` containing:

```dotenv
MCP_REMOTE_URL=https://YOUR_DOMAIN/mcp
CREDENTIAL_ENCRYPTION_KEY=YOUR_RAILWAY_ENCRYPTION_KEY
MCP_PROVISION_CONFIRMED=true
MCP_ADMIN_TOKEN=YOUR_SEPARATE_RAILWAY_ADMIN_TOKEN
```

Run locally:

```sh
ENV_FILE=.env.provision npm run credentials:provision
```

The command reads the OS keyring, encrypts locally and uploads only an encrypted envelope over HTTPS with the separate admin token. It does not print tokens or save a plaintext export. OAuth mode can instead use `MCP_OPERATOR_ACCESS_TOKEN` or operator client credentials. Keep `GOOGLE_KEYRING_ACCOUNT` consistent if you changed the default account label.

Bearer mode compares exact strong tokens using fixed-length constant-time hashes and rejects missing/incorrect tokens. It is a limited trusted-backend integration, not a full OAuth authorization flow for arbitrary MCP clients. Tokens do not expire automatically; rotate them deliberately and keep them out of frontend code. OAuth remains the default mode unless bearer is explicitly selected.

With `MCP_AUTH_MODE=oauth`, HTTP accepts signed RS256/ES256 JWTs with the configured issuer, resource audience, expiry and approved `client_id`, `azp`, or machine-to-machine `sub`. Permissions come from `scope` or provider `permissions`, and missing tokens receive a protected-resource metadata challenge. Read scope permits previews in both modes; live actions still require write scope, feature gates, target restrictions and confirmation.

`MCP_RESPONSE_MODE=auto` preserves streaming when needed; `sse` forces modern results to stream. Older 2025-era stateless clients are supported too. Health/metadata routes never call Google. Provisioning is outside MCP tool discovery and disabled by default.

The included GitHub workflow runs offline tests and builds/checks the Linux container, non-root Node execution, readiness and volume persistence after restart with no Google account. This workflow must run before claiming the image is verified. Railway volume-backed redeploys can have brief downtime; do not repeat uncertain writes just because a service restarted.
