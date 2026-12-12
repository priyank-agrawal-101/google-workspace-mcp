# Learning checkpoints

| Plan stage | Implemented behavior | Reproduce/learn |
|---|---|---|
| P0 | Pinned official SDK, working SQLite and macOS keyring | `npm run check:keyring`; understand separate secret/operational stores. |
| P1 | SDK-owned stdio lifecycle, result mapping, clean shutdown | MCP subprocess tests; understand host versus model versus server. |
| P2 | Five schemas, Unicode MIME, URL parsing and accurate offline previews | `npm run demo`; see that preview is not authenticated target verification. |
| P3 | State/PKCE callback, secure OAuth store, refresh, scope status, disconnect | Auth tests; user completed browser consent and MCP status validates granted scopes. Live expired-token refresh/disconnect checks remain pending. |
| P4 | Google metadata/adapters, tab and revision selection, safe errors | HTTP-mocked adapter tests; avoid exposing document bodies. |
| P5 | Durable claims, dispatch states, replay and rolling-hour reservations | Storage tests across six processes; learn why uncertainty blocks a retry. |
| P6 | Gated draft and send endpoints | Application/HTTP tests; draft is a write even though it does not deliver. |
| P7 | Exact append at end-of-segment with optional tab and revision control | Append request tests and one approved live append; exact before/after text preservation verified without index arithmetic. |
| P8 | Gated live harness, docs, client examples and offline smoke test | Follow live-testing/client-setup docs; external proof remains pending. |

Source files keep transport, pure preparation, live policy, credential handling and network requests separate. `Application` wires them together explicitly; `WriteCoordinator` is shared by all write tools. No provider-specific routing or extra transport is needed to understand the first server.

The important reliability lesson: Google's success and local persistence are not one transaction. Recording dispatch intent first makes a crash recoverable without automatic duplicate delivery, at the cost of sometimes requiring human inspection. Stable caller keys and external verification are essential.
