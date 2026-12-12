# Client setup — checked 12 December 2026

Build once with `npm run build`. Use an absolute Node executable, absolute `dist/index.js`, and `ENV_FILE` pointing to your local `.env`. Do not put OAuth tokens or client secrets into host configuration. Keep host approval enabled. General stdio support is sufficient; no model-provider API is used by this server.

## Codex

Use [examples/codex.config.toml](../examples/codex.config.toml) in a chosen user/project configuration after replacing paths. Official [Codex MCP docs](https://developers.openai.com/codex/mcp/) document `mcp_servers`, `command`, `args`, and `env`. Config parsing for this server was verified with installed **codex-cli 0.177.3** using non-persistent CLI overrides. No existing user config was changed. Interactive agent/tool invocation has not yet been exercised.

## VS Code

Installed VS Code is **1.150.0**. Current [configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) distinguishes portable Copilot `mcpServers` configuration from editor-managed `servers` configuration.

- [Portable example](../examples/copilot.mcp.json): workspace-root `.mcp.json` if offered by the guided Copilot flow.
- [Editor-managed example](../examples/vscode.mcp.json): `.vscode/mcp.json`, for the editor-managed/compatible harness.

Alternatively run **MCP: Add Server**, select **Command (stdio)**, provide the direct Node launch command, and choose an appropriate configuration destination. Review the generated config. Do not install both examples as separate copies of the same server. UI connection/tool execution remains a user-side check.

## Claude Code

The official [MCP docs](https://code.claude.com/docs/en/mcp) support:

```sh
claude mcp add --env ENV_FILE=/absolute/path/to/mcp-server-learning/.env --transport stdio google-workspace-learning -- /absolute/path/to/node /absolute/path/to/mcp-server-learning/dist/index.js
```

Quote any argument containing spaces. This registers a server in the selected client scope; run it deliberately, not as an installation hook. Claude Code CLI is not installed here, so syntax is documentation-checked, not runtime-tested. Use `/mcp` to inspect the connection after setup.

## First host check

Reconnect, list all five tools, and ask for a dry-run email preview. Confirm the result says `status: dry_run` and target access was not checked. Live writes require separate account consent, local policies, and approval of exact actions. The real SDK client smoke tests already verify the server protocol; this host check verifies the client configuration/UI.
