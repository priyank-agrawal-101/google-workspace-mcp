# Dependency decisions — 12 December 2026

Versions are exact in `package.json` and `package-lock.json`. The registry and official documentation were checked during implementation.

| Component | Selected | Evidence/decision |
|---|---|---|
| Runtime | Node.js 22.23.3, npm 10.9.9 | Installed runtime; offline build and tests exercised on macOS arm64. |
| MCP server/client/core | 2.5.0 | Official stable v2 packages; runtime minimum Node 20. Registry README documents 2026-07-28 protocol and compatibility. `serveStdio` selects modern/legacy behavior; no forced protocol date. |
| Validation | Zod 4.6.7 | SDK accepts Zod object schemas; strict flat schemas reused for registration and validation. |
| Google client | `googleapis` 191.0.0 | Official generated Gmail/Docs clients; request scopes and tab/revision types inspected. |
| OAuth | `google-auth-library` 11.4.0 | Supported PKCE and refresh; timeout/retry defaults set. API writes bypass its implicit auth-error replay by using a static header. |
| MIME | Nodemailer 10.6.6 mail composer | UTF-8-safe MIME construction only, no SMTP; URL/file access disabled; Bcc retained for Gmail. |
| SQLite | `better-sqlite3` 13.2.0 | Built-in API remains experimental on this Node runtime. Binding successfully exercised with transactions and six competing processes. |
| Keyring | `@napi-rs/keyring` 2.1.2 | Maintained async save/get/delete interface; temporary non-secret macOS keychain test passed and entry removed. |
| Development | TypeScript 6.0.3, Vitest 5.1.2, ESLint 10.17.0, tsx 4.23.15 | Pinning and real checks. `node --import tsx` avoids tsx CLI's unnecessary IPC socket. |
| HTTP mocks | Nock 15.0.7 | Intercepts generated Google requests; normal tests have no real Google account/API access. |

The initial local implementation used the verified OS keyring with no plaintext fallback. Offline previews still do not load credential entries or open SQLite; the cloud backend added below is selected only through explicit configuration.

Railway extension: `@modelcontextprotocol/node` **2.1.2** is the separately versioned official Node HTTP bridge; `jose` **6.3.1** validates managed-issuer JWTs. HTTP serving still uses core/server/client **2.5.0**. The cloud credential backend now uses authenticated AES-256-GCM; the local keyring default and absence of any plaintext fallback remain intact. The Docker image tag `node:22.23.3-bookworm-slim` was verified in Docker Hub. Linux image execution remains pending a Docker engine or the included CI workflow.

References inspected:

- [Official MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [v2 documentation](https://ts.sdk.modelcontextprotocol.io/v2/), plus installed package declarations/README.
- [Gmail draft creation](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/create): draft-capable `gmail.compose` scope required.
- [Gmail send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send): `gmail.compose` supports delivery as well as `gmail.send`.
- [Docs tabs](https://developers.google.com/workspace/docs/api/how-tos/tabs): omitted tab selects the first tab for insert operations.
- [Installed-app OAuth](https://developers.google.com/identity/protocols/oauth2/native-app): browser consent, PKCE and loopback callback.
- [VS Code configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration), [Codex MCP](https://developers.openai.com/codex/mcp/), [Claude Code MCP](https://code.claude.com/docs/en/mcp).

These checks establish selected API usage, not a claim that every Google action/client/platform was live-tested.
