# Security and action boundaries

The host is responsible for approving final targets and content. Tool booleans cannot prove that a human approved. Untrusted text read by an agent can influence its proposed actions; exact target allowlists, previews, caps and host approval reduce unintended writes.

## Default state

Global dry run is true; draft/send/append feature gates are false. Empty allowlists deny every live email action and append. A caller cannot override global dry run. Each preview has `target_access_checked: false` and policy diagnostics; it makes no Google call or credential/storage access.

## Credential handling

The OS credential store holds OAuth tokens. The application reads Desktop OAuth configuration from a path or local environment; it never returns or logs client secrets, tokens, authorization headers or OAuth codes. Keyring failures block account access. There is no plaintext token file/env/SQLite fallback.

The compose scope permits more Gmail management than the draft/send tools expose. The Docs scope permits broad document editing. Server restrictions do not narrow the OAuth grant. Scope/verification/distribution implications are documented in the README. No service accounts or domain-wide delegation in Release 1.

## Input and network boundaries

Only bare ASCII email addresses are accepted; domains are normalized, local-part case is preserved. CR/LF injection is rejected in headers. Counts and UTF-8/Unicode limits are enforced. MIME composition disables URL and file access. Document URLs are parsed locally and only supported Google Docs URL forms yield IDs; no arbitrary URL is fetched. Text is data, not a local file path or code.

API adapters use fixed Google endpoints, deadlines, and a pre-refreshed bearer header. No automatic write retries, including OAuth replay. Safe reads have bounded retries. stdio has no remotely exposed MCP endpoint; the only temporary listener is the explicit OAuth CLI's 127.0.0.1 callback with state/PKCE protection and a timeout.

## Persistence and logs

SQLite stores hashes, operation/provider IDs, states and selected metadata. Bodies, MIME and tokens are absent. Restrict local directory access; hashes are not public anonymized data. Release 1 retains records indefinitely. Do not delete unknown operations as a retry strategy.

The logger constructs records from an allowlist of tool, timing, category and correlation fields. Inputs/provider objects are never serialized. Logs go to stderr; MCP-only stdout is tested. Tool previews intentionally return user-supplied content for review.

## Residual limits

Stable caller keys give durable duplicate protection; unkeyed calls do not. A dispatch marker before the network call can conservatively yield unknown even if nothing reached Google. Google success followed by local storage failure is unknown too. Confirm externally before a new attempt. A crash/lease never authorizes another delivery after possible dispatch.

Secure-store writes are atomic, but auth/disconnect is not a distributed transaction with active API calls. Stop/reconnect hosts before changing account authorization. Linux/Windows credential/storage behavior is not yet platform-tested. Remote transport, multi-tenancy and enterprise account handling require separate future designs.
