# Opt-in live verification

Normal tests and the offline demo never touch a real Google account. This script is an explicitly enabled test harness, not a required startup step.

## Current inputs and outstanding setup

Set your real test recipient and disposable document in your local `.env`; the examples below use **test@example.com**. Google browser consent and current-token validation were verified during development. Dedicated-account confirmation, exact test targets and approved live actions remain required for live verification. Default configuration keeps global dry run enabled, so live writes remain blocked.

Use a dedicated Google account and a disposable existing document. For a personal account, perform separately approved manual tool checks rather than claiming the dedicated-account test suite passed. Google metadata access and tokens remain governed by the connected user's consent.

## Exact proposed payloads

All email test actions use:

```json
{
  "to": ["test@example.com"],
  "subject": "MCP learning project test",
  "body": "This is an explicitly approved test from the Google Workspace MCP learning server."
}
```

The document test appends this exact string with the default two-newline separator:

```text


MCP learning project: approved append-only test.
```

First review and authorize the selected draft, append, and send individually. Creating a draft does not deliver email, but it still changes account data. Record existing document content before the append and verify it remains intact afterward.

## Run conditions

After OAuth and approved configuration, set locally:

```dotenv
RUN_LIVE_TESTS=true
LIVE_TEST_ACCOUNT_ACKNOWLEDGED=true
LIVE_TEST_RECIPIENT=test@example.com
LIVE_TEST_DOCUMENT_ID=YOUR_DISPOSABLE_DOCUMENT_ID
LIVE_TEST_RUN_ID=YOUR_STABLE_TEST_RUN_ID
DRY_RUN=false
```

Set allowlists and only the intended feature gates. Then independently enable reviewed actions:

```dotenv
GMAIL_DRAFT_ENABLED=true
LIVE_TEST_DRAFT_CONFIRMED=true
DOCS_APPEND_ENABLED=true
LIVE_TEST_APPEND_CONFIRMED=true
# Enable only after explicit delivery approval:
EMAIL_SEND_ENABLED=true
RUN_LIVE_SEND_TEST=true
LIVE_TEST_SEND_CONFIRMED=true
```

Run `npm run test:live`. It reports the run ID, authentication status and document metadata, then only the confirmed/enabled actions. Missing global conditions prevent every Google call. Missing per-action confirmation skips that action. The send needs both send-test flags as well as server policy. Confirming these env flags is not a substitute for reviewing the actual payload with the user.

The script stops at the first tool error; never proceed blindly after `OUTCOME_UNKNOWN`. Reuse the same `LIVE_TEST_RUN_ID` for the same approved actions so confirmed successes replay. Changed payload/new run IDs represent new writes; inspect unknown results first. Default generated IDs are printed, but explicitly setting a stable ID is preferred.

Verify the draft and delivery through Gmail, and document content through Google Docs UI. This avoids requesting additional broad read scopes just for tests. Record provider IDs and results without tokens/bodies in logs. Disable test flags and restore `DRY_RUN=true` afterward.
