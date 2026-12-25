---
name: feature-mcp
description: Use when changing MCP configuration, Hub call approvals, MCP Apps and external MCP access (tokens, OAuth, remote). Not for tool navigation; see feature-conversation-tools.
---

# MCP settings development

Use for Settings MCP list/discovery/add/login/remove/config, Hub call approvals and sign-in requests, MCP App views and External MCP access (grants, OAuth clients, remote access). Conversation Tools UI and protocol/runtime clients are separate scopes; read their feature skill only when those layers change.

## Source starts

- `src/features/settings/ui/McpSettings.tsx` and `ExternalMcpAccess.tsx` own the outgoing list and incoming access; `McpServerDetail.tsx` is the per-server detail sheet, `hooks/useMcpHub.ts` loads Host state and runs OAuth, and `model/mcpCatalog.ts` merges provider rows with the Host inventory by alias.
- `src/features/settings/model/mcp.ts`, `mcpSettingsCache.ts`, native `src-tauri/src/mcp.rs` and Host `host/mcp/mcp-tokens.ts` own data/authority.
- Host `host/mcp/mcp-http.ts` composes `host/mcp/http/` and the authorization server `host/mcp/oauth-server/`. `host/mcp/hub/approval-policy.ts` is the one approval policy for Hub calls.
- MCP App views: `src/features/sessions/model/mcpAppBridge.ts` and `host/mcp/hub/app-requests.ts`. Session sign-in requests: `host/mcp/hub/oauth/sign-in-requests.ts`.
- Read [surfaces](references/surfaces.md) for operation identifiers, bridge boundaries and checks.

## Preserve

- Keep outgoing provider configuration, project credentials, bycoda OAuth and incoming local-Host grants under their respective owners.
- Hub-managed servers persist on their owning Host. Keep management scoped, revision-checked and separate from provider configuration, and omit launch details and credentials from inventory responses.
- Adopt supported provider settings into the owning Host vault. A project has one effective connection per server identity. Project connections override global connections under the same model-visible name. Process, HTTP session and cache keys must isolate effective credentials.
- Hub hosting, process sharing, adoption and the per-process memory cap follow the rules in [surfaces](references/surfaces.md).
- Keep project HTTP headers and stdio environment values in the owning Host's vault. Return metadata only and apply values when new bycoda sessions load the server.
- Keep bycoda OAuth scoped to the owning Host and selected project. Inherit the global login until the project completes its own sign-in or explicitly disconnects. A session's sign-in becomes an owner-device request; neither the session nor a push carries the address or a credential.
- ByWire is the product name for the MCP side (code: `host/mcp/hub/`, gateway `host/mcp/http/bywire*.ts`). The `bywire` tool is the only way an agent reaches a server that is not attached to its session; `conversation_tools_*` serve bycoda's own actions and only point to it.
- Every Hub call (gateway, wired, MCP App) asks `approval-policy.ts`. Provider handlers skip their own prompt only for calls the Host gates, matched against the launch's recorded wired servers, and fail closed. Delegated children stay within their parent's servers and mode. See [approvals](references/surfaces.md#approvals-and-delegated-children).
- Incoming grants retain owning local Host, project/tool/read-write scope, expiry validation and owner credential gates. Write scope is not send/publish approval. The Hub scope permits read-only gateway calls and never inherits conversation permissions.
- OAuth clients are approved only by the owner's match code on an owner device. Their tokens resolve to the grant shape, stay bound to their resource and never authorize `/rpc`, `/mcp/ext` or WebSocket. `/mcp` is local only for direct ingress; remote access is off by default and OAuth-only. See [external access](references/surfaces.md#external-access-oauth-and-remote).
- Provider configuration, discovery, list rendering, native file edits, gateway results and one-time secrets keep the contracts in [surfaces](references/surfaces.md#settings-and-provider-configuration-contracts).

## Workflow

1. Trace the edited outgoing command or incoming RPC through its actual native/Host dispatcher; do not infer capability from a type or similarly named method.
2. Use shared rows, overlays, stable async controls and local status/error provenance; keep both topic owners alive when switching views.
3. Run focused cache/model/UI or token-service checks from the map; exercise auth/scope/remove cancellation, stale refresh, expiry, unknown create and revoke failure using isolated config/grants.

## Focused checks

Use the tests in the [surface map](references/surfaces.md) for the changed operation.

## References

- Read [surfaces](references/surfaces.md) for source and test maps.
- Read [decision provenance](references/decisions.md) when changing continuous-list behavior, approval modes, external access or delegated children; it does not authorize configuration or grant mutations.
- User behavior: [MCP connections](../../../docs/guides/mcp.md).
