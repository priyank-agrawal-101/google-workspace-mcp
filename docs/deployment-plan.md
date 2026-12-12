# Deployment plan: Google Workspace MCP on Railway

**Target:** [Railway](https://railway.com), connected to [our GitHub repository](https://github.com/priyank-agrawal-101/google-workspace-mcp).\
**Purpose:** Make the same five tools available to our other project through authenticated HTTPS.\
**Status:** HTTP, JWT authorization, encrypted credentials, provisioning commands, healthchecks and container configuration implemented. Railway/managed-issuer setup and target-container execution remain to be verified.\
**Date:** 12 December 2026.

Related documents: [problem statement](problemStatement.md), [architecture](architecture.md), [local implementation plan](implementation-plan.md), and [verification status](verification-status.md).

## 1. Recommended first deployment

**Updated first-deployment choice:** use the implemented `MCP_AUTH_MODE=bearer` for our single trusted backend. Configure strong, separate `MCP_BEARER_TOKEN` and `MCP_ADMIN_TOKEN` values, with `MCP_BEARER_SCOPES=mcp:read` initially. Auth0/issuer/client-ID configuration is not required in this mode. Google OAuth, encrypted credentials, durable write state and confirmations remain unchanged. This is a limited service-to-service mode; the managed OAuth design below remains the alternative for broader MCP authorization compatibility.

Deploy one service with one replica, one Google account and one persistent Railway volume. Keep the local `stdio` workflow. Add standard MCP Streamable HTTP at `/mcp`, with authentication and authorization for the other project's backend. Reuse the existing schemas, `Application`, Google adapters, write coordinator and SQLite operation records.

Use a managed OAuth 2.0 authorization server that supports API access tokens and machine-to-machine clients; Auth0 or an existing compatible provider is a practical option. The other project's backend obtains a token for this MCP resource and sends it in the Authorization header. Validate current MCP authorization requirements and the chosen provider's discovery/resource support before implementation. Do not build an authorization server ourselves.

This first deployment assumes the other project has a trusted backend and an MCP-capable client. Browser/mobile apps must call their backend rather than hold service credentials. Interactive third-party MCP clients may need a different OAuth client flow later. A REST adapter is optional future work if the other project cannot use MCP.

## 2. Current readiness and remaining work

| Area | Current state | Railway work |
|---|---|---|
| Five tools and shared business logic | Implemented | Reuse unchanged. |
| Validation, previews, gates and allowlists | Implemented | Preserve across HTTP. |
| Durable idempotency and send cap | Implemented in SQLite | Persist on a Railway volume. |
| Google consent and scope validation | Verified locally | Provision matching credentials securely to the cloud. |
| Docs metadata and approved append | Live check passed; original text preserved | Repeat a separately approved cloud check. |
| Gmail draft/send | Implemented; one approved live send confirmed by Google; draft tested with mocks | Draft live validation pending; cloud delivery needs its own approved test. |
| Transport | Local stdio and authenticated HTTP implemented/tested | Configure public URL and managed issuer. |
| Credential storage | Keychain and encrypted-file backend implemented/tested | Provision the record and runtime encryption key. |
| Remote client identity/permissions | JWT issuer/audience/client/scope validation implemented/tested | Configure the actual managed provider. |
| Container, healthchecks and Railway config | Files and CI checks implemented; local HTTP process checks passed | Run the Linux image and Railway checks. |

`node dist/index.js` now selects stdio or HTTP through `MCP_TRANSPORT`. HTTP requires validated issuer, audience, client IDs and encrypted-store settings. Railway uses encrypted credentials rather than the local keychain.

## 3. Target architecture

```mermaid
flowchart TD
    Backend[Other project's backend / MCP client] -->|Request resource access token| Issuer[Managed OAuth authorization server]
    Backend -->|HTTPS + bearer access token| Edge[Railway TLS edge]
    Edge --> HTTP[Node HTTP adapter /mcp]
    HTTP --> Identity[Validate issuer, signature, audience, expiry and client permissions]
    Identity --> Registry[Official MCP SDK and existing five tools]
    Registry --> App[Shared Application and write policies]
    App --> DB[(Volume: SQLite operation state)]
    App --> GoogleAuth[Google OAuth manager]
    GoogleAuth --> Store[Volume: encrypted Google credential record]
    Store --> Key[Encryption key from Railway secret variable]
    App --> Google[Google Gmail / Docs APIs]
    Admin[Local operator provisioning command] -->|Admin token + encrypted record| Provision[Temporary credential provisioning endpoint]
    Provision --> Store
```

There are two independent authorizations:

- **Remote MCP authorization:** permits our other project to call selected server tools.
- **Google authorization:** permits the server to act on the connected Google account.

Google consent does not authenticate an incoming MCP caller. Railway HTTPS provides transport encryption, not permission to use tools.

## 4. Implemented components and design requirements

The components below now exist in `src/http/server.ts`, `src/http/authorization.ts`, `src/auth/encrypted-credential-store.ts`, `src/auth/store-factory.ts`, the operator scripts, Dockerfile and Railway config. Their design requirements remain listed here; actual cloud acceptance is still pending.

### A. HTTP transport and lifecycle

- Add explicit `MCP_TRANSPORT=stdio|streamable-http` selection. Default to `stdio` locally; set HTTP explicitly on Railway.
- In HTTP mode bind to `0.0.0.0` and use Railway's injected `PORT`; use a validated local port fallback only outside Railway.
- Use the selected official SDK's supported Node HTTP integration. Preserve streaming responses rather than buffering a complete SSE response with `arrayBuffer()`.
- Register identical tools/results in both modes. Share the application, credential manager and operation repository within the service process.
- Authenticate before dispatch, validate host/origin according to current MCP guidance, and apply a bounded HTTP body limit, timeouts and per-client request limits. Start with a 1 MiB body limit; existing tool limits still apply.
- Permit the configured service hostname and Railway's documented healthcheck host on health routes. Absent Origin on a backend request is different from an invalid supplied Origin.
- On SIGTERM stop accepting new work, drain in-flight operations within a bounded grace period, and close transport/database resources once. A single client disconnect must not close the shared application.
- Never automatically replay a write after an HTTP timeout, broken stream, process restart or deployment.

### B. Remote authentication and authorization

- Register this server as an API/resource with the managed issuer; use the canonical HTTPS `/mcp` URL as the resource/audience where supported.
- Verify JWT signature against trusted issuer keys, issuer, audience, expiry and permitted client identity. Never accept a Google access token as a remote MCP credential.
- Implement the protected-resource metadata and authentication challenges required by the negotiated MCP authorization profile. For this resource, verify support for `/.well-known/oauth-protected-resource/mcp` and managed authorization-server discovery.
- Give the other project's backend a dedicated machine-to-machine client. Keep that client's secret in the other project's backend secret store, not in this repository or a frontend.
- Enforce separate permissions such as `mcp:read`, `mcp:write:docs`, and `mcp:write:gmail`; restrict admin credential provisioning to a separate operator client with `mcp:admin:credentials`.
- Apply permissions to tool calls, not only connection setup. Feature flags, confirmation, target allowlists and rate limits remain additional gates.
- Cache trusted issuer keys with bounded refresh and fail safely on invalid/unverifiable tokens. Do not log bearer headers, raw JWTs or secret-bearing discovery errors.

A public static-token endpoint with no standards-compatible authorization design is not the intended deployment. The chosen managed issuer and the other project's token flow must be checked together before accepting production traffic.

### C. Encrypted credential backend

- Extend the existing `CredentialStore` interface with an encrypted-file implementation, selected by configuration. Keep OS keyring as the local default.
- Store only authenticated encryption envelopes on the volume. Use AES-256-GCM with a fresh nonce for each write, a version/key identifier, authentication tag and validated plaintext record.
- Put the 32-byte encryption key in a Railway secret variable, never beside the encrypted file, in Git, in the image or in logs. Missing/incorrect keys must fail clearly.
- Persist refresh results atomically: restrictive temporary file, durable write, rename in the same directory, and appropriate permissions. Serialize credential updates in the one-process deployment.
- Keep the account namespace stable across refresh/redeploy; changing Google accounts requires a new namespace. Stop/drain live work before replacing authorization.
- Store neither plaintext refresh tokens nor raw token JSON in environment variables or SQLite.

### D. Credential provisioning

For the first deployment, provision the already-authorized Desktop-app credential record using the **same Google OAuth client ID and secret**. A refresh token is tied to its OAuth client; switching to a new Web client requires fresh consent.

The implemented `npm run credentials:provision` command reads the OS keyring, encrypts the credential record, obtains an admin resource token and uploads the encrypted envelope to an authenticated `/admin/credentials` endpoint. It must not print tokens, put them in command arguments, or expose provisioning as an MCP tool. The remote endpoint validates the envelope and writes it atomically using the encrypted store.

Enable provisioning only deliberately, with global dry run and all live-write gates off. Disable the endpoint after provisioning. Subsequent replacement requires draining the service and repeating this controlled procedure. Keep the provisioning encryption key and operator client credentials in a private local environment file or secret store; they must not be committed.

Do not copy the entire local `.env` to Railway or manually paste refresh tokens into a model prompt. The current loopback `npm run auth` flow runs locally; it is not a public hosted OAuth callback. A hosted Google reauthorization flow would require a separately implemented Web OAuth client, HTTPS callback, state/PKCE and admin restrictions.

### E. Health and packaging

- Add `GET /healthz` for minimal process liveness and `GET /readyz` for initialization, volume access, database/schema, auth configuration and validation of any existing encrypted record.
- Readiness must not send mail, create drafts, modify documents or require a Google API round trip. No connected Google account can be a valid preview-only state; report account status through the protected tool.
- Use a multi-stage Dockerfile with a pinned supported Node 22 Debian-based image. Build with `npm ci` and TypeScript; runtime contains production dependencies and built JavaScript.
- Verify Linux native dependencies, including SQLite, in the target image. Run the service as a non-root user and validate volume ownership using Railway's current volume guidance.
- Add `.dockerignore` excluding `.env*` except the example, `.git`, dependencies, local data, credentials, keys, token files and coverage. Never pass secrets as Docker build arguments.
- Add `railway.toml` with Dockerfile build selection, `/readyz` healthcheck, bounded deployment healthcheck timeout and restart policy. Start with direct Node execution, not a development runner.

Implemented files: `src/http/server.ts`, `src/http/authorization.ts`, `src/auth/encrypted-credential-store.ts`, `scripts/provision-credentials.ts`, `scripts/verify-remote.ts`, `Dockerfile`, `.dockerignore`, `railway.toml`, and HTTP/crypto tests. Exact filenames may change; keep responsibilities separate.

## 5. Railway configuration

The following settings are implemented and validated. Use `examples/railway.env.example` as the runtime template and the README for operator commands. Do not commit real values.

For bearer mode, replace the managed-issuer/client-ID entries below with `MCP_AUTH_MODE=bearer`, `MCP_BEARER_TOKEN`, optional separate `MCP_ADMIN_TOKEN`, and `MCP_BEARER_SCOPES`. The admin token is required when provisioning is enabled and must differ from the backend token. The issuer-based entries apply only to `MCP_AUTH_MODE=oauth`. Both modes require the public `/mcp` URL and encrypted-store configuration.

| Setting | Railway value / purpose |
|---|---|
| `NODE_ENV` | `production` |
| `MCP_TRANSPORT` | `streamable-http` |
| `MCP_HOST` | `0.0.0.0` |
| `PORT` | Read the value Railway injects; do not hard-code a separate listening port. |
| `MCP_PUBLIC_URL` | Canonical `https://SERVICE_DOMAIN/mcp` |
| `MCP_AUTH_ISSUER` | Trusted managed authorization-server issuer URL. |
| `MCP_AUTH_AUDIENCE` | Registered MCP resource identifier. |
| `MCP_AUTH_ALLOWED_CLIENT_IDS` | Explicit approved backend client IDs. |
| `MCP_ADMIN_CLIENT_IDS` | Separate operator client IDs. |
| `CREDENTIAL_STORE` | `encrypted-file` |
| `GOOGLE_CREDENTIAL_PATH` | `/data/google-credentials.enc.json` |
| `CREDENTIAL_ENCRYPTION_KEY` | Secret base64-encoded 32-byte key. |
| `CREDENTIAL_PROVISIONING_ENABLED` | `false`; temporarily true only for controlled provisioning. |
| `GOOGLE_CLIENT_ID` | Matching original Google Desktop OAuth client ID. |
| `GOOGLE_CLIENT_SECRET` | Matching client secret, stored as a Railway secret. |
| `GOOGLE_REDIRECT_URI` | Original loopback URI for the imported client; no public callback is implied. |
| `GOOGLE_CLIENT_SECRET_FILE` | Unset; local file paths do not exist in the container. |
| `APP_DATA_DIR` | `/data` |
| `SQLITE_PATH` | `/data/operations.sqlite` |
| `DRY_RUN` | `true` for initial deployment. |
| `GMAIL_DRAFT_ENABLED` | `false` initially. |
| `EMAIL_SEND_ENABLED` | `false` initially. |
| `DOCS_APPEND_ENABLED` | `false` initially. |
| Email/document allowlists | Exact approved targets; empty lists deny live writes. |
| Existing size/send/time limits | Retain current conservative defaults. |
| Live test flags | Off; never run live tests on startup/deploy. |

Use Railway Variables for runtime secrets. Use separate values for staging/production and for the other project's backend OAuth client. Do not bake secrets into GitHub workflows, build logs or Docker layers.

## 6. Persistent volume and deployment behavior

Mount one Railway volume at `/data`. It holds the encrypted credential file, SQLite database and associated WAL/SHM files. Volumes are mounted at runtime, not Docker build or pre-deploy time; initialize paths/schema during service startup.

Run **one replica** for this SQLite/file-based design. Do not introduce independently writable replicas or a second service with separate operation state and assume duplicate protection is shared. Multi-instance scaling requires a different persistence/coordination design.

Railway documents brief redeploy downtime for volume-backed services because it prevents old/new deployments from simultaneously mounting the same volume. A healthcheck does not remove that constraint. Clients may reconnect after deployment, but must preserve stable keys and inspect uncertain writes before issuing a new action.

Duplicate protection is scoped to a service's persisted account/tool/key records. Local and cloud installations with separate databases do not share history. For fresh cloud workflows use environment/project/job-specific keys; if migrating existing workflows, migrate a coherent SQLite backup and matching account namespace before resuming them.

Use SQLite's online backup facility or a controlled shutdown for backups; do not copy only the main database while an active WAL contains changes. Protect volume backups and retain the matching encryption key/version separately. Test restoring to staging. Restoring older operation history can lose knowledge of completed writes; reconcile affected actions before resuming.

## 7. Ordered execution plan

| Phase | Work | Exit evidence |
|---|---|---|
| D0 — Confirm integration | Check other project's backend/MCP client, managed issuer, scopes and one-account model. | Working token-flow design and canonical resource URL strategy. |
| D1 — HTTP and authorization | Add SDK HTTP serving, issuer validation, tool permissions, limits, health and shutdown. | Discovery/previews pass locally; unauthenticated and wrong-scope calls denied. |
| D2 — Cloud credentials | Add encrypted store and controlled admin provisioning; preserve existing keyring mode. | Encryption/tamper/key/refresh/atomic-save tests pass; no plaintext artifacts. |
| D3 — Container | Add Dockerfile, ignore rules and Railway config; test Linux/native dependencies. | Container listens on injected port and passes offline HTTP checks. |
| D4 — Railway staging | Connect GitHub branch, configure variables/volume/domain, deploy with writes off. | `/readyz` succeeds and authenticated remote discovery returns five tools. |
| D5 — Google provisioning | Provision the authorized record through the admin path, then disable provisioning. | Protected auth status is validated; credential persistence survives restart. |
| D6 — Approved live proof | Preview, then separately approved draft/append/send checks on selected targets. | Actual results, preserved document text and no duplicate on keyed replay. |
| D7 — Integrate and release | Connect the other project, check restart/rollback/recovery, review runtime configuration. | A real end-to-end backend workflow and verified persistence. |

D1–D2 implementation and local tests are complete. D3 container files and CI checks exist, but Docker Desktop/Engine is still needed for local image verification; a VS Code Docker extension alone is insufficient. Real issuer configuration and D4–D7 cloud checks remain pending. Railway dashboard configuration alone may take roughly 30–60 minutes once the code, secrets and account access are ready. These are estimates, not measured deployment guarantees.

A pending Gmail live test does not block an authenticated preview-only staging deployment. Keep any unverified live capability disabled until its own approved check passes.

## 8. Railway dashboard steps

1. Create a Railway project and service from `priyank-agrawal-101/google-workspace-mcp`; select the branch containing reviewed deployment code. Prefer a staging environment first.
2. Confirm Railway detects the root `Dockerfile` and uses the lockfile. Do not run OAuth or live tests during build/pre-deploy.
3. Attach the `/data` volume and configure one replica. Set `RAILWAY_RUN_UID=0`; the entrypoint initializes root-owned volume permissions, then starts Node as the non-root `node` user.
4. Add the proposed runtime settings and secrets, keeping `DRY_RUN=true` and every live-write feature gate `false`.
5. Generate the service's public domain. Register/update the canonical MCP resource/audience with the managed issuer; set approved hosts/origins appropriately.
6. Set `/readyz` as the deployment healthcheck. Railway uses the injected `PORT`; allow its documented `healthcheck.railway.app` host for health requests.
7. Deploy and inspect safe startup logs. Expect short downtime on later volume-backed redeploys.
8. Verify unauthorized denial and authorized discovery/previews before provisioning Google credentials.
9. Temporarily enable admin provisioning, transfer the encrypted record with the operator command, then disable provisioning and reconnect.
10. Complete D5–D7 with concrete approved payloads and record results. Do not enable sends merely because deployment health is green.

Railway deployment healthchecks are readiness gates, not continuous uptime monitoring. Configure separate monitoring for availability and safe failure counts.

## 9. Connect the other project

The backend should:

1. Obtain a short-lived access token for this MCP resource from the managed issuer using its approved machine-to-machine credentials.
2. Connect its standard Streamable HTTP MCP client to `https://SERVICE_DOMAIN/mcp` with the bearer header.
3. Discover the five tools and call an offline preview first.
4. Review/authorize final content in the application's user workflow. Set the relevant confirmation flag only for the exact approved action.
5. Provide stable keys such as `production:project-name:job-id:docs-append`; persist the key and result across client restarts.
6. Refresh remote-client authorization when needed, without automatically replaying an uncertain write. Retry only when the prior outcome and server guidance permit it.

The other project receives its MCP access token, not Google's refresh token or the credential encryption key. No provider-specific model integration belongs in this server. Client/provider configuration syntax must be verified against that project's actual framework during D0.

## 10. Required verification

Normal tests remain offline and use fake issuer keys/tokens and fake Google adapters. Add meaningful tests for:

- HTTP discovery/results and modern/legacy protocol support needed by actual clients; streaming and connection cleanup.
- Missing, expired, wrong-issuer/audience, untrusted-client and insufficient-scope tokens; admin isolation and disabled provisioning.
- Host/origin checks, request limits, readiness semantics and bounded shutdown.
- Encrypted record round-trip, tamper detection, wrong/missing key, atomic refresh save and credential replacement while draining.
- No plaintext secrets in logs, Git, image contents or published examples.
- SQLite/credential persistence across restart; keyed replay consumes no extra quota or write.
- Linux container build and local `stdio` regression checks.

Cloud acceptance:

- [ ] Unauthorized `/mcp` requests are denied; health endpoints reveal no credentials.
- [ ] Approved backend client discovers exactly the five intended tools.
- [ ] Dry runs cause no Google writes or quota reservations.
- [ ] Google auth status reports validated granted scopes after provisioning.
- [ ] Credentials, namespace and operation results survive a controlled redeploy.
- [ ] Separately approved live capabilities succeed; document content preservation is checked.
- [ ] Repeating a confirmed key returns the stored result rather than another external action.
- [ ] The other project's actual backend completes one intended workflow.
- [ ] Provisioning is disabled after use; production gates/targets reflect only approved capabilities.
- [ ] Backup/restore and uncertain-outcome recovery procedures are documented and tested in staging.

## 11. Operations, rollback and secret changes

Log safe operation categories, timings and correlation IDs. Monitor authentication failures, Google authorization problems, rate limits, unknown outcomes and storage failures; never capture bodies, tokens or headers.

Keep the last known-good application image/commit. Roll back application code only after checking database/encryption-format compatibility. Do not automatically restore old SQLite state or old credential files during a code rollback. Do not discard uncertain records to get past a failure.

Rotate remote client credentials through the managed issuer and reconnect clients. Rotate encryption keys through a controlled, tested re-encryption procedure with backups and key identifiers. For revoked Google consent, drain writes and provision freshly authorized credentials. A changed account must not reuse the old account namespace/results.

## 12. Decisions and boundaries

Before implementation, confirm the other project's client/framework, the managed issuer, staging/production environments and approved Google account. This plan assumes one trusted backend integration first; multi-user SaaS, independently writable replicas and public third-party client onboarding are later designs.

Creating this document does not deploy a Railway service, create a paid resource, move credentials, publish code or authorize new Google writes. Deployment implementation and external setup should follow the concrete phases above.

## 13. Official references checked for this plan

- [Railway Dockerfiles](https://docs.railway.com/guides/dockerfiles): root Dockerfile detection and build behavior.
- [Railway volumes](https://docs.railway.com/guides/volumes): runtime mount timing, permissions and persistence.
- [Railway healthchecks](https://docs.railway.com/guides/healthchecks): injected `PORT`, healthcheck host, deployment-only checks and volume-backed downtime.
- [Railway variables](https://docs.railway.com/guides/variables) and [backups](https://docs.railway.com/reference/backups): consult current behavior during setup.
- [Official MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization): verify the selected HTTP/authorization APIs and provider interoperability during D0–D1.
- [Google installed-application OAuth](https://developers.google.com/identity/protocols/oauth2/native-app): client-bound refresh credentials and local consent.

Railway volume, Dockerfile and healthcheck documentation was reviewed on 12 December 2026. The code is implemented and locally tested; actual managed-provider, Linux-container and Railway acceptance checks remain pending.
