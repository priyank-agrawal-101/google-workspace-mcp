# Implementation plan: Google Workspace MCP Server

**Source:** [problemStatement.md](problemStatement.md).\
**Design:** [Architecture plan](architecture.md).\
**Goal:** Reach a working offline MCP demonstration quickly, then finish all Release 1 controls and Google operations without redesign.

## 1. Delivery strategy and effort

Build vertical slices with a runnable checkpoint after each. Use one codebase and one npm workflow. Start with the protocol and previews, then OAuth and durable writes, then live integrations. Google Cloud setup can happen while offline code is being developed; no code milestone should wait for OAuth consent until it needs a real account.

Estimated focused engineering effort is **20–32 hours**, with **the first MCP connection targeted within 2–4 hours** and **all five tools plus offline write previews within 4–7 hours**. Allow roughly **3–5 working days for a first learning project**, depending on learning pace and credential-store/platform issues. These are planning ranges, not verified delivery promises; Google consent, verification, account restrictions, and user availability can add elapsed time.

The release is not finished when tools are stubs or only mocked. All five tools, durable controls, client verification, and documented opt-in live outcomes are required. If external setup is blocked, finish the offline implementation and document the precise remaining live checks.

## 2. Ordered work packages

### P0 — Verify dependencies and remove setup risks (1–2 hours)

Tasks:

- Confirm the installed/supported Node.js LTS and npm; choose ESM/strict TypeScript.
- Verify current official MCP SDK package/imports and a minimal stdio example. Pin stable versions and record the sources/date.
- Prove a maintained credential adapter can save/load/delete a temporary non-secret value in the macOS keychain; remove it afterward. Record other-platform prerequisites.
- Prove SQLite transactions and the chosen binding work on the selected runtime. Prefer the stable built-in API when available.
- Verify MIME composition dependency and Google client timeout/retry controls, including auth-related write replay.
- Resolve Google Docs tab/revision syntax and Gmail scope support from official docs.

Deliverable: a short dependency decision record in `docs/dependency-decisions.md`, pinned runtime/package choices, and a working protocol spike retained as the scaffold rather than throwaway infrastructure.

Exit: no unresolved choice that would force replacing the protocol, storage, or auth boundary later. If an OS store is unavailable, document it and keep offline development moving; live OAuth waits for secure storage.

### P1 — Scaffold and real MCP connection (1–2 hours)

Tasks:

- Create `package.json`, lockfile, TypeScript config, ESLint config, `.gitignore`, `.env.example`, and runtime pin.
- Add `dev`, `build`, `start`, `lint`, `typecheck`, and `test` scripts. `start` launches the built entrypoint directly; client examples avoid npm banners on stdout.
- Add explicit application construction, SDK registration, safe stderr logger, result mapper, and shutdown handling.
- Register `google_auth_status` with an honest disconnected/stub result while auth is pending.
- Add one real MCP client/subprocess test for discovery, a call, and disconnect.

Exit: a standard client discovers and calls the tool; stdout is protocol-only; build and basic checks pass.

Learning checkpoint: explain how the host launches the server and why stdout cannot contain ordinary logs.

### P2 — All five contracts and offline previews (2–3 hours)

Tasks:

- Implement shared schemas and all five canonical registrations from specification section 6.
- Implement email/header validation, counts/byte limits, MIME composition, Docs ID/URL normalization, separators, and Unicode counts.
- Implement validated config/defaults and pure policy diagnostics.
- Implement effective global/per-call dry run and exact previews; no credential/database/Google dependency on this path.
- Keep confirmation optional in schemas and required/true only on the live path.
- Read tools return honest authentication errors until P3/P4; unfinished live handlers must not report success.

Tests: Unicode/header injection, size boundaries, malformed URLs, all recipients checked, default-deny lists, preview fidelity, and zero external side effects. Use throwing fakes to prove offline paths do not access credentials, storage, or Google.

Exit: the MCP client discovers five tools and can preview an email, draft, and append with no Google credentials. This is the first useful demonstration.

### P3 — OAuth lifecycle and real auth status (3–5 hours)

Tasks:

- Implement the narrow credential store and per-user external storage paths.
- Add `npm run auth` and `npm run disconnect`; accept local OAuth application configuration without copying secrets into the repo.
- Implement state validation, supported PKCE, loopback callback timeout/cleanup, refresh persistence, and safe revocation/removal.
- Derive scope requests and missing-scope status from enabled capabilities; avoid redundant Gmail scopes.
- Implement stable authorization namespace and refresh coordination.
- Replace auth-status stub with validated/refreshed status and safe next steps.
- Document Google Cloud setup and testing-mode restrictions as the code is built.

Tests: callback mismatch/timeout, missing credentials/store, refresh/expiration, scope mapping, token update, redaction, and partial disconnect failure.

Exit: offline tests cover the lifecycle. With explicitly authorized setup, the user can complete OAuth and see credential-free auth status. A source client-secret JSON is consumed by path only during that setup; never print it.

### P4 — Google metadata and adapter boundaries (1–2 hours)

Tasks:

- Create typed Google adapters and safe error normalization, explicit deadlines, bounded read retries, and no write retries.
- Implement Docs metadata lookup with selected fields and tab metadata.
- Confirm target default-tab behavior and revision facilities against the chosen API version; document them.
- Define draft/send/append adapter request/result interfaces for the write coordinator.

Tests: authentication, not-found, permission, rate-limit, timeout, metadata filtering, invalid tab, and safe-read retry bounds.

Exit: metadata tool works against mocks and, when authorized, an accessible document without returning its body. No write functionality is enabled by this milestone.

### P5 — Durable operation coordinator and send limits (3–5 hours)

Tasks:

- Create versioned SQLite schema, short transactions, unique keyed claims, ownership/lease handling, and safe result persistence.
- Implement semantic payload hashing, same-key replay, mismatch/in-progress conflict, unkeyed internal operation IDs, and retention rules.
- Implement claimed/dispatching/succeeded/failed/uncertain transitions and conservative crash recovery.
- Implement rolling-hour send reservations covering concurrent processes; replays consume no quota.
- Handle database failure before dispatch as a blocked write; after potential dispatch as `OUTCOME_UNKNOWN`.
- Expose one small write coordinator used by all three write tools; avoid a generic workflow engine.

Tests: real temporary SQLite, simultaneous claims, cap boundary, restart after dispatch marker, active-owner protection, persistence failure after Google success, uncertain-result replay, and quota release/retention.

Exit: a fake write adapter is invoked at most once for a stable key, uncertain operations never redeliver automatically, and concurrent sends cannot exceed the cap. This checkpoint precedes every real Google write.

### P6 — Gmail drafts and sending (2–3 hours)

Tasks:

- Connect prepared MIME and Google adapters through the shared live gates/coordinator.
- Implement `gmail_create_draft` with compose scope and `confirm_create_draft`.
- Implement `gmail_send_email` with send-cap reservation and `confirm_send`.
- Return safe provider IDs only on confirmed success; no automatic network/client/auth replay of writes.
- Document exact steps to switch global dry run off and enable only the intended capability.

Tests: every disabled/missing/false gate, to/cc/bcc restrictions, scope failure, duplicate replay, definitive failure, unknown timeout, and no call to send from draft creation.

Exit: mocked Gmail behavior is complete. Dedicated-account draft/send tests remain explicitly gated until P8.

### P7 — Append-only Docs writes (2–3 hours)

Tasks:

- Connect append to the same gates/coordinator; enforce document allowlist and confirmation.
- Fetch target metadata/tab/revision for a new write, then construct an end-of-segment insertion request.
- Use exact prepared text, supported write control, and tab semantics; never calculate hard-coded body indexes.
- Return confirmed IDs/title/URL/count and accurately labeled revision metadata if present.

Tests: unchanged existing content in adapter/component scenarios, request shape, separators/Unicode, tabs/defaults, revision conflict, inaccessible target, keyed replay, and ambiguous mutation.

Exit: append is complete against mocks; previews and live requests use the same insertion text.

### P8 — Live proof, client setup, and usable release (2–4 hours)

Tasks:

- Add `test:live` with explicit `RUN_LIVE_TESTS` gating, dedicated account/recipient/document checks, and separate `RUN_LIVE_SEND_TEST` gate. Feature flags and tool confirmations still apply.
- Prepare exact test payloads for review before any real draft, send, or append. Obtain authorization for the concrete actions; approval need not be repeated for already authorized identical actions.
- Demonstrate one draft, one approved send, metadata lookup, and one approved append; verify through Gmail/Docs UI as needed.
- Finish README, security notes, troubleshooting, milestone notes, and verified VS Code/Codex/Claude Code examples. Test at least one actual host.
- Validate from a clean temporary checkout/copy with `npm ci`; normal tests remain offline. Never launch live tests as part of this check.
- Record supported/tested platforms and external blockers honestly; do not imply every client/platform was exercised.

Exit: all specification section 13 acceptance items have evidence or an explicitly documented external blocker. A blocked required live check prevents claiming full release completion.

## 3. Critical path and efficient execution

```mermaid
flowchart LR
    P0[P0 Verify] --> P1[P1 MCP scaffold]
    P1 --> P2[P2 Offline previews]
    P2 --> P3[P3 OAuth]
    P3 --> P4[P4 Metadata and adapters]
    P4 --> P5[P5 Durable controls]
    P5 --> P6[P6 Gmail]
    P6 --> P7[P7 Append]
    P7 --> P8[P8 Live proof and release]
    Cloud[Google Cloud setup by owner] --> P3
```

Use the first working slice as the base for the next; do not rebuild scaffolding. Write README commands when each command begins working. Use one schema definition and one prepared payload for all consumers. Run focused tests during each package, then the normal full suite at integration checkpoints. Broaden tests only for changed behavior, unresolved concerns, or required release checks.

Do not spend early time on Docker, publishing, HTTP, REST/OpenAPI, attachments, formatting, provider calling loops, an encrypted fallback when keychain works, or speculative abstractions. Keep all Release 1 safety behavior; speed comes from sequencing and reuse rather than omitting it.

This plan describes work ordering, not permission to commit, publish, deploy, or perform real Google mutations. It does not require delegation to other agents.

## 4. Verification workflow

Implement these scripts and keep the normal workflow predictable:

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

Use `npm run dev` for development and `node dist/index.js` as the documented direct MCP launch command once built. The subprocess smoke test performs protocol checks without Google access. Authentication and live tests are separate explicit commands; never include them in `test`, `build`, install hooks, or startup.

After a work package, report its runnable behavior, meaningful test result, learning point, and any remaining blocker. Do not add broad repetitive checks for documentation-only changes.

## 5. Acceptance traceability

| Specification requirement | Main package | Evidence |
|---|---|---|
| Sections 4–5: runtime, SDK, stdio, neutrality | P0–P1 | Pinned dependencies; real discovery/call/shutdown; clean stdout. |
| Section 6: five canonical tools and schemas | P2, P4, P6–P7 | Tool list, schema cases, preview and confirmed result checks. |
| Sections 6–7: previews and confirmations | P2, P6–P7 | No-side-effect fakes; all global/tool gate combinations. |
| Sections 8–9: OAuth, scopes, secure storage, defaults | P3 | Mock lifecycle checks; opt-in auth demonstration; setup guide. |
| Sections 9–10: allowlists, quotas, durable idempotency | P2, P5–P7 | Exact matching, SQLite concurrency/restart tests, unknown outcomes. |
| Sections 10–11: safe failures, retries, logs | P1, P4–P7 | Redaction captures; zero write retries; failure classification. |
| Sections 11–13: live proof and client usability | P8 | Gated dedicated-account results, host verification, clean setup. |
| Sections 3 and 12: learning and deliverables | Every package, P8 | Brief checkpoint notes, runnable examples, final checklist. |
| Section 14: future transports | Deferred | Architecture preserves handlers; no Release 1 network endpoint. |

## 6. Main risks and immediate responses

| Risk | Response |
|---|---|
| SDK examples or package names have changed | Verify a working stdio spike before implementing tools. |
| Keyring/native storage breaks setup | Test early; document platform dependencies; offline previews continue. |
| OAuth app/account restrictions or verification delays | Prepare Cloud setup early; finish mock/offline work; label blocked live proof. |
| Google client silently retries/replays writes | Inspect/configure behavior and test dispatch count before live operations. |
| Crash after Google mutation but before local success save | Durable dispatch marker and `OUTCOME_UNKNOWN`; no automatic retry. |
| Multiple hosts launch separate server processes | SQLite uniqueness, reservation transactions, and claim ownership checks. |
| Preview differs from actual inserted/sent content | Share normalized preparation functions; hash semantic payload. |
| Scope expansion while enabling drafts | Capability-specific consent and clear reauthorization guidance. |
| Learning scope grows during implementation | Complete the required local release before taking deferred extensions. |

## 7. First execution checkpoint

Start with P0 and P1, then complete P2. The first reviewable result should be a standard MCP client listing all five tools and returning accurate offline previews with no account setup. Next, establish secure OAuth and durable controls before enabling any real write. The authoritative product requirements remain in `problemStatement.md`; these two plans guide execution without duplicating or replacing that file.
