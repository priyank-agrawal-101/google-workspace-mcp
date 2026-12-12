# Architecture plan: Google Workspace MCP Server

**Authority:** [problemStatement.md](problemStatement.md). This plan implements Release 1 without changing its contracts.\
**Scope:** One local Node.js process, one authorized account, five MCP tools, `stdio`.\
**Companion:** [Implementation plan](implementation-plan.md).

## 1. Design approach

Use a small modular application, not separate services. The official MCP SDK owns the protocol. Tool handlers own orchestration, pure functions own validation and preview construction, and Google adapters own network calls. A shared write coordinator owns durable operation state and Gmail send reservations.

Keep the offline path independent of Google authentication, credential-store access, and database initialization. Open the database and load credentials only when a live operation needs them. Validate configuration on startup, but require OAuth application credentials only for auth/live commands. This makes the first demonstration fast and simplifies testing.

Do not build HTTP, a REST adapter, a web UI, plugin infrastructure, a dependency-injection framework, or a generic workflow engine for Release 1. Construct dependencies explicitly in one composition function.

## 2. Component diagram

```mermaid
flowchart TD
    Host[Agent host / MCP client] <-->|stdin / stdout| MCP[Official SDK and tool registry]
    MCP --> Tools[Five tool handlers]
    Tools --> Prepare[Pure validation, normalization, payload preparation]
    Prepare --> Preview[Offline preview response]
    Tools --> Policy[Live gates, confirmation, allowlists, scopes]
    Policy --> Writes[Write coordinator]
    Writes --> DB[(SQLite operations and send reservations)]
    Writes --> Gmail[Gmail adapter]
    Writes --> Docs[Docs adapter]
    Tools --> Reads[Auth status and document metadata]
    Reads --> Auth[OAuth manager]
    Reads --> Docs
    Gmail --> Auth
    Docs --> Auth
    Auth --> Store[OS credential store]
    Auth --> Google[Google APIs]
    Gmail --> Google
    Docs --> Google
    Tools --> Results[Safe result and error mapping]
    Results --> MCP
```

Only MCP messages go to stdout. A logger accepting explicitly approved fields writes to stderr; it must never serialize an entire input, error, request, or response object.

## 3. Stack and verification decisions

| Area | Preferred choice | Selection/check before implementation |
|---|---|---|
| Runtime | Supported Node.js LTS, ESM, strict TypeScript | Pin `.node-version` and `engines`; confirm SDK and storage compatibility. |
| MCP | Official stable TypeScript SDK | Verify current package/imports, structured results, annotations, stdio lifecycle, and negotiated protocol support. |
| Validation | Zod supported by the selected SDK | Reuse one schema definition for registration and validation; no parallel handwritten JSON schemas. |
| Google | `googleapis` and its supported auth client | Configure explicit timeouts and disable automatic write retries; verify effective behavior. |
| MIME | Maintained Nodemailer mail-composer module | Use composition only, not SMTP transport; test UTF-8, folding, CRLF, and base64URL output. |
| SQLite | Node's built-in SQLite if stable/supported on selected LTS | Otherwise use a maintained compatible SQLite binding; avoid an ORM and native-build surprises. |
| Credentials | Maintained cross-platform OS-keyring adapter | Prove save/load/delete on macOS first; document Linux/Windows prerequisites and tested status. Do not select an abandoned wrapper. |
| Local paths | Small platform-aware application-data helper | Resolve paths independently of the client's working directory. |
| Development | `tsx`, TypeScript, ESLint, Vitest | npm lockfile; one build path; no bundler initially. |

Versions are verified and recorded in the first milestone, not invented in this planning document. A credential backend failure blocks live account access but leaves offline previews usable. An encrypted fallback is optional if the OS store works; never implement a plaintext fallback to save time.

## 4. Modules and ownership

```text
src/
  index.ts                    # stdio entrypoint, shutdown, safe startup errors
  app.ts                      # explicit dependency construction
  server.ts                   # SDK server and five tool registrations
  config.ts                   # validated settings and per-user paths
  tools/
    auth-status.ts
    gmail-create-draft.ts
    gmail-send-email.ts
    docs-get-info.ts
    docs-append-text.ts
  schemas/
    email.ts                  # shared email fields plus per-tool confirmation
    docs.ts
  preparation/
    email.ts                  # normalized email and composed MIME
    document.ts               # supported URL parsing and exact inserted text
  policy/
    write-policy.ts           # gates, confirmations, allowlists, scope requirements
    write-coordinator.ts      # claim, reservation, dispatch, outcome persistence
  google/
    gmail.ts                  # create draft / send; no retry loop
    docs.ts                   # metadata / append; safe-read retry helper
    errors.ts                 # classify Google failures without raw response exposure
  auth/
    oauth.ts                  # consent callback, refresh, capability status
    credential-store.ts       # narrow OS-store interface and implementation
  persistence/
    database.ts               # schema, short transactions, lazy open
    operations.ts             # claims, state changes, lookup
    send-reservations.ts
  results.ts                  # domain result -> SDK text/structured output
  logger.ts                   # approved fields only, stderr
scripts/
  auth.ts
  disconnect.ts
tests/
  unit/
  integration/                # mock adapters + real stdio subprocess test
  live/                       # explicitly gated dedicated-account tests
examples/
docs/
```

Services can initially be small functions inside the Google modules. Extract another service layer only if it removes actual duplication. Export narrow interfaces for the credential store, Google operations, clock, and operation repository; inject fakes in tests. No repository interface is needed for every helper.

## 5. Tool flow and shared payloads

The five exact tool names and input/output contracts come from specification section 6. Confirmation fields must be optional at schema level so previews can omit them; enforce `true` for live calls in policy. Preserve all documented defaults and error codes.

For each write:

1. Parse input and validate addresses, headers, counts, IDs, and limits.
2. Normalize the semantic payload and prepare the exact MIME or inserted text.
3. Resolve `effectiveDryRun = config.DRY_RUN || input.dry_run === true`.
4. If dry run, return the prepared preview plus policy diagnostics and `target_access_checked: false`; no Google calls, database writes, quota use, or credential-store reads.
5. For live calls, check feature gate, action confirmation, exact allowlists, account authorization, and capability-specific scopes.
6. Resolve an existing idempotent outcome or atomically claim a new operation. A replay still passes current authorization/policy, but does not need another send reservation or Google target lookup.
7. For a new Docs append, get metadata/tab/revision information before dispatch. This is a safe read, not proof of edit access.
8. Reserve send capacity for a new Gmail send, mark dispatch intent durably, then call the write endpoint exactly once.
9. Persist a safe confirmed result or an uncertain/definitive failure. Return through the shared result mapper.

Use one prepared semantic payload for preview, hashing, and request construction. Hash normalized behavior-changing data, not MIME bytes containing generated dates or message IDs. Exclude confirmation and dry-run flags. Resolve defaults before hashing and include document tab selection and separator-derived insertion text. Do not lowercase case-sensitive email local parts, sort recipients casually, or trim meaningful body text.

Reject arbitrary URLs; extract IDs only from supported `docs.google.com` document URLs. Do not issue HTTP requests to the caller-provided URL. Email allowlists use exact normalized domains/addresses and cover `to`, `cc`, and `bcc`. Apply the same restrictions to live drafts.

Read-only tools bypass write claims and quotas. Document info returns selected metadata only; use a response field mask where supported. Auth status distinguishes absent credentials, refreshed/validated authorization, missing scopes, and unavailable validation rather than claiming a stored token is valid.

## 6. Durable writes and SQLite model

Store operational metadata outside the repository. Use schema versioning, a busy timeout, explicit short transactions, and database/file permissions suitable for the platform. WAL may be enabled on a local filesystem after compatibility checks. Never hold a transaction while waiting for Google.

| Table | Essential columns |
|---|---|
| `operations` | Internal operation ID, opaque account namespace, tool, optional caller key, payload hash, state, safe result JSON, safe error code, timestamps, owner ID/lease information. |
| `send_reservations` | Operation ID, account namespace, reservation time, status: reserved/consumed/released. |
| `schema_version` | Migration version. |

Use a unique constraint on `(account_namespace, tool, caller_key)` when a caller key exists. Calls without keys still receive internal operation IDs for quota/outcome tracking, but separate calls cannot be deduplicated. Safe results contain provider IDs and selected metadata, not bodies, raw previews, tokens, or MIME.

```mermaid
stateDiagram-v2
    [*] --> claimed: atomic claim
    claimed --> failed: confirmed pre-dispatch failure
    claimed --> dispatching: durable dispatch intent
    dispatching --> succeeded: Google confirms and result persists
    dispatching --> failed: definitive rejection without mutation
    dispatching --> uncertain: timeout, connection loss, crash, or persistence failure
    succeeded --> succeeded: same-key replay
    uncertain --> uncertain: return OUTCOME_UNKNOWN
```

`dispatching` means the request may have reached Google. If success is received but saving the result fails, report `OUTCOME_UNKNOWN`; the durable dispatch marker prevents another attempt. A crash after dispatch intent but before network delivery may conservatively become uncertain too. This trade-off prevents accidental duplicates.

Do not let one process mark another active process's claims abandoned on startup. Use an owner/lease or equivalent verified ownership mechanism. Another caller seeing an active claim gets `CONFLICT` with an in-progress message; expired dispatch intent becomes uncertain, never eligible for automatic redelivery. Same key/different hash always conflicts.

Reserve Gmail send capacity transactionally against the rolling-hour count of reserved and consumed sends. Replays consume no new capacity. Release only when dispatch definitely did not occur or a documented response proves no delivery. Keep uncertain sends counted conservatively for the window. A `RATE_LIMITED` result states when capacity may become available.

Keep unresolved records; document a retention period for confirmed outcomes and that deleting them weakens duplicate prevention. No automated reconciliation using broader Gmail read scopes in Release 1.

## 7. Authentication boundaries

OAuth runs in a separate explicit CLI command. Generate state, validate the callback, use a loopback listener with a bounded lifetime, and use supported PKCE. Do not log callback query strings or tokens. Store token material through `CredentialStore`; persist refresh updates there too.

Calculate requested scopes from intended enabled capabilities. Drafts need `gmail.compose`; send-only can use `gmail.send`; Docs uses `documents`. Verify whether the draft scope satisfies send without adding redundant access. Scope changes require documented re-consent. Do not add profile/mailbox scopes just to show account email.

Bind an opaque account namespace to the stored authorization. Keep it stable through refresh; rotate it on a new authorization when identity cannot be reliably matched. This safely reduces cross-session replay rather than sharing results across accounts. Do not use an access token or a logged email as the namespace.

Disconnect attempts revocation, deletes local credentials, and reports partial revocation failure safely. Concurrent refreshes in a process should share one refresh operation. Document multi-process token-store coordination behavior and verify it in the storage spike.

The currently supplied OAuth client JSON can be used during later authorized setup. This planning task does not read, copy, or embed its secrets. Future setup should accept a local file path through a CLI/config option and never print its contents.

## 8. Google request and failure rules

- Gmail: compose a plain-text RFC-compliant MIME message; use only `users.drafts.create` and `users.messages.send` with `userId="me"`.
- Docs: use metadata lookup and `batchUpdate.insertText.endOfSegmentLocation`; verify tab syntax against the selected API. Prefix exact separators; count inserted Unicode code points.
- Use supported revision control for append where practical. A mismatch is a clear conflict, not a reason to repeat blindly.
- Safe reads: at most two retries with jitter, a total deadline, and respect for `Retry-After` within that deadline.
- Writes: zero automatic retries, including SDK/client defaults and implicit auth-related replay. Refresh authorization before dispatch where possible; verify the Google client's actual replay behavior.
- Distinguish definitive rejection from uncertain mutation. Do not declare every HTTP/network error safely retryable.
- Map failures to specification codes; callers see safe messages and retryability, never raw provider exceptions.

## 9. Testing and later transport seam

Pure helpers get targeted tests for Unicode, headers, URL parsing, separators, and limits. Fake adapters exercise policy and outcomes. A real SQLite database in a temporary directory exercises restart/concurrency behavior. A real MCP subprocess test discovers all tools, calls offline previews, captures stdout/stderr, and closes the connection. Assert behavior rather than source-code structure.

Opt-in dedicated-account tests cover the external effects. Human Gmail/Docs verification avoids adding broad read scopes just for testing. Track macOS execution and label Linux/Windows claims according to actual checks.

Later HTTP code constructs the same application and registers the same tools with another SDK transport. REST, if added, calls the same handlers. Remote-client authorization is separate from Google OAuth. No transport may bypass write policy or persistence.
