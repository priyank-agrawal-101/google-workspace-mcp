# Final Problem Statement: Google Workspace MCP Server

**Project:** `google-workspace-mcp`\
**Purpose:** Build our first MCP server as a learning project, then use it as a reusable local integration.\
**Status:** Consolidated specification, ready to guide implementation.\
**Date:** 12 December 2026

This document consolidates the two original problem statements. It is the sole authoritative specification retained in the project for future implementation. Requirements here describe the server to be built; preparing this document does not authorize live Google actions, deployment, or publishing.

## 1. Project summary

Build a small, model- and vendor-neutral Model Context Protocol (MCP) server that lets an MCP-compatible agent host:

1. Check Google authentication status.
2. Prepare a Gmail draft without sending it.
3. Send a plain-text email after explicit user approval.
4. Inspect the metadata of an existing Google Doc.
5. Append plain text to that document after explicit user approval.

Start with TypeScript, Node.js, and local MCP `stdio`. Keep Google operations separate from transport code so the same services can support standard MCP Streamable HTTP later.

The server must contain no OpenAI, Anthropic, Gemini, Groq, or other model-provider SDKs, API keys, or model-routing logic. An agent host connects to the MCP server and exposes its tools to a model. MCP support depends on that host; a model or provider does not automatically become MCP-compatible because this server exists.

## 2. Problem and intended use

AI agents can draft useful emails and notes, but taking action in Gmail and Google Docs often requires repeated integration work: OAuth, refresh tokens, MIME encoding, input validation, error handling, and client-specific glue.

We want one understandable integration that can be reused across compatible agent hosts. It should be small enough to learn from and reliable enough to use afterward with a personal Google account or an individual Google Workspace account.

Example workflow: ask an assistant to prepare release notes, preview an email to a test recipient, approve sending, and append the same notes to a designated project-log document. Each external action remains a separate, explicit tool call.

## 3. Learning outcomes

By completing the project, we should understand:

- MCP initialization, tool discovery, schemas, tool calls, results, and transport lifecycle.
- The distinction between a model, an agent host, an MCP client, and an MCP server.
- How to build and inspect a local `stdio` server without corrupting protocol output.
- Google OAuth consent, scope selection, secure token storage, refresh, and disconnect.
- Gmail MIME/base64URL encoding and Google Docs append-only API requests.
- Validation, side-effect controls, dry runs, allowlists, and limits.
- Why retries and idempotency require special care for external writes.
- How to test the protocol and Google adapters separately.

Develop in small, working milestones. Each milestone should include a short explanation, a runnable demonstration, appropriate checks, and a note about what remains. Avoid abstractions that do not help this project.

## 4. Decisions and release boundaries

| Area | Decision | Reason |
|---|---|---|
| Language | TypeScript with strict checking | One language for schemas, tools, and Google integration; suitable for later npm distribution. |
| Runtime | A supported Node.js LTS release | Verify SDK requirements during implementation and pin the selected version. |
| Package manager | npm with a committed lockfile | Simple setup and repeatable installs. |
| First transport | MCP `stdio` | Learn the standard local integration before adding network deployment. |
| Account model | One user-delegated Google account per local server | Supports personal Gmail and individual Workspace users without multi-tenancy. |
| Content | Plain-text email and plain-text document append | Keeps the initial contracts and validation understandable. |
| Write policy | Global dry run by default; live sends and appends separately disabled | A new installation can be explored without changing Google data. |
| Allowlists | Required for live email delivery and document append | Restrict initial use to approved recipients and documents. |
| Draft creation | Included, with a separate feature gate and additional scope | Useful learning step, but creates real account data and needs broader Gmail access. |
| Persistence | SQLite for operation state; separate credential store | Durable duplicate prevention without mixing tokens with operational records. |
| Distribution | Local setup first; npm packaging and Docker later | Finish a usable server before publishing or hosting it. |

### Release 1: required usable local server

All five tools, OAuth setup/disconnect, previews, validation, policy controls, durable idempotency, tests, and documentation are required. A milestone with stub tools is a learning checkpoint, not the completed release.

### Later extensions retained from the source drafts

- Standard MCP Streamable HTTP with authentication and deployment hardening.
- Optional REST/OpenAPI adapter for hosts without MCP support; reuse the same handlers. This is a separate API, not an MCP transport or a guarantee of provider compatibility.
- HTML email and attachments, with MIME and decoded-size limits; the earlier draft's 10 MB attachment default is a candidate to validate against Google limits.
- Optional heading, heading-level, timestamp, and formatting helpers for appended content. Style only newly inserted content.
- Document last-modified time if it can be obtained with justified additional API access.
- User-selected file access using `drive.file`, where the selection workflow supports it.
- npm executable/`npx` packaging, MIT license, and a Dockerfile for HTTP deployment.
- Enterprise service-account/domain-wide-delegation support, only as a separate deployment design.

These extensions do not block Release 1. Do not add email reading/search/deletion, document creation, existing-content editing, Sheets, general Drive management, a chat UI, model calls, billing, or multi-tenant SaaS to the initial release.

## 5. Core architecture and MCP behavior

Use a verified stable release of the official TypeScript MCP SDK. Confirm the package names, runtime requirements, supported protocol revisions, and API syntax against current official documentation during implementation; record and pin the selected versions. The source draft's specific SDK v2 package and protocol-date claims are candidates to verify, not established compatibility guarantees.

Use the SDK for initialization, discovery, calls, transport, and protocol negotiation. Support the versions the SDK negotiates with clients rather than forcing an unsupported revision.

Separate these responsibilities:

1. **Transport/server:** MCP lifecycle and tool registration.
2. **Tools and schemas:** input validation and consistent results.
3. **Policy:** dry-run resolution, feature gates, confirmation, allowlists, limits.
4. **Services/adapters:** OAuth, Gmail, and Google Docs operations; mockable API boundaries.
5. **Persistence:** idempotency, operation state, and rate-limit metadata.
6. **Credential store:** protected tokens outside the repository.

All required inputs must be explicit. Do not depend on hidden model context or change business logic based on the client name. Keep schemas flat and use basic JSON Schema types, properties, required fields, arrays, enums, and descriptions. Avoid unnecessary unions and schema references; correctness and the MCP SDK's schema requirements take precedence over speculative provider restrictions.

Provide accurate side-effect annotations where supported, an example per tool, structured results, and a short readable text response. In `stdio` mode, stdout is exclusively MCP protocol output; logs and startup errors go to stderr. Shut down cleanly on client disconnect.

## 6. Canonical tools and contracts

Use these names consistently. Earlier names `auth_status`, `docs_get_info`, and `docs_append_text` are replaced by the names below; Release 1 does not need aliases.

### 6.1 `google_auth_status`

No required arguments. Report connection status, granted/missing required scopes, active write gates, global dry-run state, and a useful next step if setup or reauthorization is needed. Return the connected account email only if safely available without adding an unjustified scope; otherwise omit it.

Never return tokens, credential paths containing secrets, client secrets, or credential-file contents. Do not claim validity solely because a token file exists.

### 6.2 Shared email fields

Both email tools use:

| Field | Type | Requirement |
|---|---|---|
| `to` | array of email strings | Required; at least one recipient. |
| `subject` | string | Required; within configured size limit. |
| `body` | string | Required; plain text, UTF-8, within configured size limit. |
| `cc`, `bcc` | arrays of email strings | Optional. |
| `reply_to` | email string | Optional. |
| `dry_run` | boolean | Optional; default false, but global dry run overrides it. |
| `idempotency_key` | string | Optional; bounded non-empty key for live operations. |

Validate every address and recipient count. Reject CR/LF in header values, including subject and reply-to. Validate using a documented address policy; do not imply that syntax validation proves an address exists.

Build a standards-compliant UTF-8 MIME message and base64URL-encode it for Gmail. Never use SMTP passwords or request a Google password.

### 6.3 `gmail_create_draft`

Creates a real Gmail draft without delivering email. Uses the shared fields plus `confirm_create_draft`, a boolean required for live draft creation and true only after the user has authorized creating the draft. It can be omitted for a dry run.

- Dry run validates and builds a preview without calling a Google write endpoint or requiring OAuth.
- Live creation requires global dry run off, `GMAIL_DRAFT_ENABLED=true`, confirmation, and the draft-capable Gmail scope.
- Apply configured recipient restrictions to drafts as well, so preview and eventual delivery policies are consistent.
- Call `users.drafts.create` with `userId="me"`; never send the draft.
- Return `status: "draft_created"`, `draft_id`, `message_id` if supplied, and a concise message.

Example: `{ "to": ["test@example.com"], "subject": "Learning MCP", "body": "Draft preview.", "dry_run": true }`.

### 6.4 `gmail_send_email`

Sends a real email from the connected account. Uses shared fields plus `confirm_send`, a boolean required and true for live sending. It can be omitted for a dry run.

- A live send requires global dry run off, `EMAIL_SEND_ENABLED=true`, confirmation, authorized recipients, and available send allowance.
- Check every `to`, `cc`, and `bcc` recipient against allowed exact addresses or exact domains. Do not use unsafe suffix matching.
- Enforce a persistent rolling-hour send cap; reserve capacity atomically before calling Google so concurrent requests cannot bypass it.
- Call `users.messages.send` with `userId="me"`.
- Return `status: "sent"`, `message_id`, `thread_id` if available, and a concise message only after Google confirms success.

Example: `{ "to": ["test@example.com"], "subject": "Learning MCP", "body": "Hello from our first server.", "dry_run": true }`.

### 6.5 `google_docs_get_document_info`

Required: `document_id`, a document ID or standard Google Docs URL. Optional: `tab_id` when needed to identify a target tab.

- Normalize supported URLs into IDs and reject malformed inputs; never fetch an arbitrary supplied URL.
- Use `documents.get` to verify accessibility.
- Return `status: "ok"`, `document_id`, `document_title`, canonical `document_url`, and available tab metadata.
- Do not expose document body text. Last-modified time is not a Release 1 requirement because the Docs response does not supply general Drive modification metadata.
- Return a clear permission/not-found error when access fails; do not infer edit permission from read access alone.

Example: `{ "document_id": "https://docs.google.com/document/d/DOCUMENT_ID/edit" }`.

### 6.6 `google_docs_append_text`

| Field | Type | Requirement |
|---|---|---|
| `document_id` | string | Required; ID or supported Google Docs URL. |
| `text` | string | Required; non-empty, not whitespace-only; size-limited. |
| `confirm_append` | boolean | Required and true for live append; optional for dry run. |
| `separator` | enum | Optional: `none`, `newline`, `blank_line`; default `blank_line`. |
| `tab_id` | string | Optional target document tab. |
| `dry_run` | boolean | Optional; global setting overrides it. |
| `idempotency_key` | string | Optional live-operation duplicate protection. |

- Produce the exact insertion text by prefixing zero, one, or two newline characters according to `separator`; do not inspect or rewrite the existing ending to adjust it.
- Dry run returns the normalized target and insertion preview without writing. It works without OAuth and explicitly reports that target accessibility was not checked.
- Live append requires global dry run off, `DOCS_APPEND_ENABLED=true`, confirmation, and an allowlisted document ID.
- Verify document metadata, then use `documents.batchUpdate` with `insertText.endOfSegmentLocation` and the selected tab where supported.
- If `tab_id` is absent, use the documented Google API default tab/segment behavior. Verify and document this against the selected API version. Reject an invalid supplied tab clearly.
- Use supported revision/write-control facilities to detect concurrent edits where practical. Do not blindly retry a revision conflict.
- Preserve all existing text and formatting; do not replace, delete, reformat, or create documents.
- Return `status: "appended"`, normalized ID, title if available, URL, and `characters_added`. Define this count as Unicode code points in the exact inserted text, including separators. Return a revision ID only if actually available and label its meaning accurately.

Example: `{ "document_id": "DOCUMENT_ID", "text": "Our first MCP learning checkpoint.", "separator": "blank_line", "dry_run": true }`.

## 7. Previews, approval, and policy order

Effective dry run is `DRY_RUN || tool.dry_run`; a caller cannot override a global dry run. Every write tool returns `status: "dry_run"` and an accurate preview when effective dry run is true. It must not create drafts, send messages, append text, consume live quotas, or persist a completed live idempotency result.

Previews may contain the user-supplied email body or append text because reviewing that content is their purpose. This is an intentional tool response, not permission to log content. Redact secrets and avoid echoing unrelated Google data.

Policy order: validate input, build normalized payload and preview, resolve dry run, enforce live gates/confirmation/allowlists/scopes, acquire idempotency and quota reservations, then call Google. A dry run must distinguish syntactic validity from authenticated target checks; it must never suggest that delivery or document access is guaranteed.

For live writes, the host must obtain user approval covering the final payload and target. Server confirmation booleans are safety gates, not proof that a human approved. Never silently disable them. Creating a draft also requires authorization, although it does not deliver mail. The host may use authorization already given for the exact action; needless repeated confirmation is not required.

Document how untrusted content can influence an agent's proposed tool inputs and how previews, allowlists, limits, and host approval reduce unintended actions. The server does not implement an agent or claim to solve prompt injection.

## 8. Google OAuth and credential handling

Use installed-application, user-delegated OAuth with a loopback callback and browser consent. Provide `npm run auth` and `npm run disconnect` or equivalent commands. Verify Google's current requirements for loopback redirects and use PKCE where supported. Never ask users to paste access tokens into a model prompt.

| Capability | Scope | Decision |
|---|---|---|
| Send email | `https://www.googleapis.com/auth/gmail.send` | Appropriate for send-only operation. |
| Create drafts | `https://www.googleapis.com/auth/gmail.compose` | Draft creation needs this or another documented draft-capable scope; `gmail.send` alone is insufficient. This scope also permits sending and broader draft management. |
| Read metadata and append to Docs | `https://www.googleapis.com/auth/documents` | Broad, sensitive document access; server allowlists limit server behavior, not Google's token permissions. |

Request the minimum scope set for the enabled capabilities. With drafts enabled, verify whether `gmail.compose` alone satisfies both Gmail tools and avoid redundant scopes. With drafts disabled, prefer send-only access. Report capability-specific scope status and explain re-consent when capabilities change. Do not request full-mailbox `https://mail.google.com/` access.

Use the OS keychain/credential manager where practical. A fallback must store encrypted credentials outside the repository with restrictive permissions and document encryption-key handling; do not keep the decryption key alongside the encrypted token. Never put plaintext refresh tokens in `.env`, SQLite, source control, logs, or tool results. If a secure store is unavailable, fail with setup guidance rather than silently weakening storage.

Refresh credentials automatically. Handle revocation and expiration without leaking provider responses. Disconnect should attempt token revocation and remove local credentials, explaining partial failure if revocation cannot be confirmed.

README setup must cover Google Cloud project creation, Gmail and Docs API enablement, consent screen, installed-app OAuth credentials, test users, sensitive/restricted scopes, applicable verification, and testing-mode token lifetime limitations. Workspace administrator restrictions may affect individual users. Service accounts and domain-wide delegation are outside Release 1.

## 9. Configuration and defaults

Validate configuration at startup. Provide a commented `.env.example`; secrets remain local. Choose and document portable per-user application-data and credential-store locations.

| Setting | Default/requirement |
|---|---|
| `LOG_LEVEL` | `info`; safe structured logging. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Needed for OAuth setup; never committed. |
| `GOOGLE_REDIRECT_URI` | Verified loopback redirect matching the configured flow. |
| `APP_DATA_DIR`, `SQLITE_PATH` | Per-user data directory outside the repo. |
| `DRY_RUN` | `true`. |
| `GMAIL_DRAFT_ENABLED` | `false`. |
| `EMAIL_SEND_ENABLED` | `false`. |
| `DOCS_APPEND_ENABLED` | `false`. |
| `EMAIL_ALLOWED_RECIPIENT_ADDRESSES` | Empty; exact address matches. |
| `EMAIL_ALLOWED_RECIPIENT_DOMAINS` | Empty; exact domain matches. |
| `DOCS_ALLOWED_DOCUMENT_IDS` | Empty; normalized exact document IDs. |
| `EMAIL_MAX_SENDS_PER_HOUR` | `20`; persistent rolling-hour window. |
| `EMAIL_MAX_RECIPIENTS` | `20` total across to/cc/bcc. |
| `EMAIL_MAX_SUBJECT_BYTES` | `998` UTF-8 bytes; MIME header folding still required. |
| `EMAIL_MAX_BODY_BYTES` | `100000` UTF-8 bytes. |
| `DOCS_MAX_APPEND_CHARACTERS` | `20000` Unicode code points, including separator. |
| `GOOGLE_REQUEST_TIMEOUT_MS` | `15000`; document adapter timeout behavior. |

Empty email or document allowlists deny live sends or appends respectively; they do not mean unrestricted access. Offline previews remain available but show policy failures clearly. Drafts enforce configured email restrictions; enabling draft creation requires configuring allowed recipients as well. Invalid values must fail clearly on stderr. Offline preview startup must not require OAuth credentials; missing credentials block authentication/live operations with useful errors.

## 10. Idempotency, errors, and reliability

For each live write with a supplied idempotency key, persist the account namespace, operation type, key, normalized payload hash, state, and safe final result. Include every behavior-changing field in the hash; exclude confirmation and preview flags. Store no body text or tokens. Document record retention and avoid expiring unresolved writes automatically.

- Same key and same payload after confirmed success: return the stored result without repeating the write, after enforcing current authorization/policy.
- Same key and different payload: return `CONFLICT`.
- Concurrent requests: atomically claim the operation so only one reaches Google.
- Record an in-flight state before dispatch; a crash or ambiguous timeout must leave an uncertain state, not permission to repeat the write.
- Ambiguous outcomes for sends, draft creation, or append: return `OUTCOME_UNKNOWN` and instruct the user to inspect Gmail/the document. Do not resend or re-append automatically.
- Safe reads may use bounded exponential backoff with jitter for rate limits and transient failures. Non-idempotent writes must not be blindly retried, including by the underlying Google client.
- Without a stable caller key, duplicate protection is limited; never claim exactly-once delivery.

Use a consistent error shape: `{ "status": "error", "code": "...", "message": "...", "retryable": false }`, mapped to the SDK's tool-error convention. An uncertain write is not automatically retryable.

Codes include `AUTH_REQUIRED`, `AUTH_EXPIRED`, `INSUFFICIENT_SCOPE`, `INVALID_ARGUMENT`, `PERMISSION_DENIED`, `RESOURCE_NOT_FOUND`, `SEND_DISABLED`, `DRAFT_DISABLED`, `APPEND_DISABLED`, `CONFIRMATION_REQUIRED`, `POLICY_DENIED`, `RATE_LIMITED`, `CONFLICT`, `OUTCOME_UNKNOWN`, `GOOGLE_API_ERROR`, and `INTERNAL_ERROR`.

Logs may contain timestamp, tool, duration, result category, and safe correlation IDs. Do not log tokens, OAuth codes, authorization headers, email addresses by default, message bodies, document text, raw API responses, or raw stack traces containing sensitive values. Keep hashes in protected operational storage rather than treating them as anonymized public data.

## 11. Testing and verification

Use an appropriate TypeScript test runner such as Vitest and mock Google adapters for normal tests. No normal build/test command may contact a real account or trigger OAuth.

Required coverage:

- Tool registration, discovery, schemas, result/error shapes, and a real MCP client/server `stdio` smoke test.
- Address validation, recipient limits, CR/LF header injection, Unicode MIME/base64URL encoding, and size boundaries.
- Effective global/per-call dry run; previews match the payload that would be written; zero write calls in preview mode.
- Feature gates and confirmation missing/false; exact recipient/domain and document allowlists.
- OAuth capability/scope mapping, refresh failure, disconnect behavior, and secret redaction.
- ID/URL parsing, tab selection, separators, append request construction, preservation of prior content, and revision conflicts.
- Persistent send caps and concurrent reservation behavior.
- Idempotency replay, payload mismatch, concurrent claims, crash/in-flight recovery, uncertain outcomes, and no automatic write retries.
- Authentication, permission, not-found, rate-limit, timeout, and generic API error mapping.
- No sensitive content in captured logs; no non-protocol stdout output.

Provide opt-in live tests using a dedicated test account, allowlisted recipient, and disposable document. Require an explicit live-test flag plus the relevant feature gate and confirmation. Live sends need a separate explicit test-send flag. No tests use the developer's personal account automatically.

Demonstrate draft creation, one approved test send, metadata lookup, and one approved append. Verify existing document content remains intact. Explain how a human can verify results through Gmail and Docs without adding broad read scopes just for tests. Use MCP Inspector or another standard client to inspect tools.

## 12. Learning milestones and deliverables

| Milestone | Working result | Learning/checkpoint |
|---|---|---|
| 1. Scaffold and protocol | Strict TypeScript project and stub auth-status tool over stdio | Explain MCP lifecycle; discover/call through Inspector or a test client. |
| 2. Offline contracts | All schemas, previews, URL parsing, MIME builder, policy defaults | Demonstrate useful dry runs without Google credentials. |
| 3. OAuth | Setup, secure storage, refresh, disconnect, real auth status | Explain scopes and confirm no credentials enter protocol output/logs. |
| 4. Document lookup | Real metadata tool | Confirm target identity and tab behavior without exposing body text. |
| 5. Durable controls | Idempotency, quota reservations, normalized errors | Verify concurrency and uncertain outcomes before live writes. |
| 6. Draft and send | Guarded Gmail tools | Test draft creation and explicitly approved delivery to a test inbox. |
| 7. Append | Guarded Docs append | Append to a disposable allowlisted document and verify preservation. |
| 8. Usable release | Full checks, setup guide, verified client examples | Reproduce setup from a clean checkout and document limitations. |

For each milestone, summarize the behavior, why it matters, checks performed, and remaining limitations. Keep changes reviewable. Create commits only when authorized; this document does not instruct an agent to publish, deploy, or alter real accounts on its own.

Required deliverables:

- Complete source with separate tools, policy, services/adapters, auth, configuration, and persistence.
- `package.json` scripts for development, build, start, lint, tests, auth, disconnect, and opt-in live tests.
- Strict TypeScript configuration, `.env.example`, `.gitignore`, and lockfile.
- Unit/component tests, MCP smoke test, and opt-in live-test instructions.
- README explaining architecture, learning sequence, Google setup, scope trade-offs, enabling writes, previews, allowlists, storage, retries, and troubleshooting.
- Verified client configuration examples for VS Code, Codex, and Claude Code where current documentation supports local MCP; label each with verification date/version. Include general command-based stdio setup.
- A short security guide and milestone learning notes.
- This `problemStatement.md` retained as the sole authoritative specification in the project.

Suggested layout: `src/{tools,schemas,policy,services,google,auth,config,persistence,errors}`, `scripts/`, `tests/{unit,integration,fixtures}`, `examples/`, and `docs/`. Keep it as simple as the implementation permits.

## 13. Release 1 acceptance criteria

- [ ] Builds, lints, and passes normal offline tests on the documented supported Node.js version.
- [ ] Runs locally with standard MCP discovery/calls, clean shutdown, and protocol-only stdout.
- [ ] Exposes all five canonical tools with stable schemas and structured responses.
- [ ] Demonstrated through at least one real MCP host; other client examples are verified and any untested combinations labeled honestly.
- [ ] A new installation defaults to previews and cannot send, create drafts, or append without deliberate configuration and action authorization.
- [ ] Dry runs work without OAuth, create no Google side effects, and state what was not verified.
- [ ] OAuth, refresh, capability-specific scopes, and disconnect work without exposing credentials.
- [ ] Draft creation uses an appropriate scope and never delivers mail.
- [ ] Live sending respects confirmation, feature gate, all recipient restrictions, and persistent rate limits.
- [ ] Metadata lookup accepts supported IDs/URLs and returns no document body.
- [ ] Live append respects confirmation, feature gate, document allowlist, tabs, and size limits; existing content and formatting remain intact.
- [ ] Durable idempotency and uncertain-write behavior pass meaningful tests; no blind write retries.
- [ ] Logs, database, repository, and tool results contain no credentials; previews are the only intentional content echo.
- [ ] Dedicated-account live checks are opt-in and document actual results and any blockers.
- [ ] README is usable from a clean checkout and separates local runtime setup from Google Cloud consent/setup time; no unverified 15-minute promise.
- [ ] Each learning milestone has a brief explanation and reproducible verification step.

Release 1 is complete when we can configure the server, understand its flow, connect an MCP host, review proposed actions, and safely use the five tools with our chosen account. HTTP, REST, attachments, and formatting are subsequent work.

## 14. Future HTTP and adapter requirements

When implemented, use standard MCP Streamable HTTP and the same tool handlers/schemas. Bind to loopback by default, validate `Origin` as applicable, protect endpoints with authentication and authorization appropriate to the current MCP specification, apply request/size/rate limits, and require TLS for remote exposure. Do not equate Google account OAuth with authenticating remote MCP clients.

A local single-user bearer-token mode may be evaluated against current guidance; a remote OAuth-protected MCP deployment must follow the applicable MCP authorization requirements. Never expose an unauthenticated write endpoint.

An optional REST/OpenAPI adapter must reuse policy, schemas, and services, validate every request, and offer no weaker write controls. Provider-specific calling-loop examples belong in documentation/examples, not core server logic. Verify each example at implementation time rather than promising universal provider support.

## 15. Official references to verify during implementation

- [MCP specification and supported revisions](https://modelcontextprotocol.io/specification/)
- [Official TypeScript MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [MCP Inspector](https://github.com/modelcontextprotocol/inspector)
- [Google OAuth for installed applications](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Gmail OAuth scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Gmail message creation and sending](https://developers.google.com/workspace/gmail/api/guides/sending)
- [Gmail draft creation](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/create)
- [Gmail message sending](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send)
- [Google Docs authorization](https://developers.google.com/workspace/docs/api/auth)
- [Google Docs documents.get](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get)
- [Google Docs batchUpdate](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate)
- [Google Docs tabs](https://developers.google.com/workspace/docs/api/how-tos/tabs)

These links are implementation references, not a claim that every current SDK, client, or API detail has been verified during this document merge.

## 16. Merge decisions and provenance

| Difference between source drafts | Final resolution |
|---|---|
| TypeScript versus optional Python | TypeScript chosen for this project. |
| Local first versus HTTP/REST from day one | Local MCP Release 1; HTTP then optional REST later. |
| Different tool names | Five canonical names in section 6; no redundant aliases. |
| Drafts optional versus required | Included with explicit scope, feature gate, and confirmation. |
| Plain text versus HTML/attachments | Plain text first; richer MIME deferred. |
| Simple append versus headings/timestamps | Exact plain-text insertion now; helpers/formatting deferred. |
| Optional/open allowlists versus stricter safety | Empty lists deny live sends/appends; configured recipient restrictions also apply to drafts. |
| Confirmation versus dry run | Both retained, with explicit preview behavior and live-policy ordering. |
| Retry all transient Google failures versus avoid duplicate writes | Bounded safe-read retries; uncertain writes require inspection. |
| Gmail send scope also assumed sufficient for drafts | Corrected: draft-capable scope required, scope set verified per capability. |
| Token file/env fallback versus protected storage | Keychain preferred; encrypted external fallback with documented key handling. |
| Last-modified metadata and provider compatibility guarantees | Defer extra API scope; verify client compatibility without guarantees. |
| Exact protocol dates/packages and fixed setup-time promises | Verify/pin during implementation; document measured setup instead. |
| Broad original brief versus first learning project | All ideas retained as required local capabilities or explicit later extensions. |

This merge sets a concrete scope for implementation; it does not execute the implementation prompts embedded in either source document.
