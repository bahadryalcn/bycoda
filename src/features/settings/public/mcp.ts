/** Public settings contract; exports stay explicit to preserve load isolation. */
export { MCP_PROVIDER_LABELS, matchesMcpAlias, scopeLabel, scopeLabelWith } from "../model/mcp";
export type { McpConnection } from "../model/mcp";
export type { McpHubServer } from "../model/mcp";
export { readProjectMcpHub, remoteMcpProjectTarget } from "../model/mcpConfigTarget";
