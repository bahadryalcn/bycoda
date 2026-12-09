# MCP surfaces

Code paths are repository-relative.

| Area                           | Owner                                                                                                                                                                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outgoing list/forms            | `src/features/settings/ui/McpSettings.tsx` (list), `McpServerDetail.tsx` (detail sheet), `McpServerConfigEditor.tsx` (entry editor), `McpSettings.module.css`; Settings model/search; `src/features/projects/ui/SearchableProjectPicker.tsx` |
| Host loading and OAuth hook    | `src/features/settings/hooks/useMcpHub.ts`; provider rows merged with the Host inventory by alias in `src/features/settings/model/mcpCatalog.ts`                                                                                             |
| Cache/parsing                  | `src/features/settings/model/mcpSettingsCache.ts`, `mcp.ts`                                                                                                                                                                                  |
| Native provider config/auth    | `src-tauri/src/mcp.rs`, `harness.rs`; registration in `lib.rs`                                                                                                                                                                               |
| Incoming grant UI              | `src/features/settings/ui/ExternalMcpAccess.tsx`, `ExternalMcpConsents.tsx`, `ExternalMcpRemoteAccess.tsx`, `ExternalMcpAccess.module.css`; model `src/features/settings/model/externalMcp.ts`                                               |
| Host tokens/HTTP/catalog/proxy | `host/mcp/mcp-tokens.ts`, `mcp-http.ts` (composes `host/mcp/http/`: request gate, grant scope and catalogs, tool calls, JSON-RPC, owner RPCs, built-in sessions), `mcp-entry.ts`, `mcp-proxy.ts`, `server.ts`                                |
| Hub call approvals             | `host/mcp/hub/approval-policy.ts`; callers `host/conversation/conversation-external-mcp-tools.ts`, `host/mcp/http/tool-calls.ts`, `host/mcp/hub/external-tools.ts`; provider scope lookup in `host/child-backend.ts`                         |
| Provider and child wiring      | `host/mcp/hub/member-hub.ts`, `src/integrations/harness/core/externalMcpLaunch.ts`, `bridgedLaunch.ts`, `acp.ts`, `conversationToolsBridge.ts`                                                                                               |
| OAuth authorization server     | `host/mcp/oauth-server/` (metadata, registration, consents, tokens, consent page, scopes)                                                                                                                                                    |
| Remote MCP access              | `host/mcp/http/request-gate.ts` (ingress, origin, limits), `host/tunnels/tunnels.ts` (owner switch, live public origins)                                                                                                                     |
| Session sign-in requests       | `host/mcp/hub/oauth/sign-in-requests.ts`, `host/mcp/hub/session-sign-in.ts`; desktop `src/features/settings/ui/McpSignInRequests.tsx`, `hooks/useMcpSignInRequests.ts`, `model/mcpDeviceSignIn.ts`; push `host/push/push-service.ts`         |
| MCP Apps                       | `host/mcp/hub/app-requests.ts`, `app-model-context.ts`, `app-resource.ts`; contracts `src/shared/model/host-contracts/mcp-apps.ts`; desktop `src/features/sessions/model/mcpAppBridge.ts`, `ui/McpAppCard.tsx`, `hooks/useMcpAppHost.ts`     |
| Hub memory cap                 | `host/mcp/hub/rss.ts`, `capacity.ts`; Settings stop line in `McpServerDetail.tsx`                                                                                                                                                            |
| Mobile                         | `mobile/src/features/mcp-requests/` (consent, sign-in), `mobile/src/features/workspace/mcp-app-view.tsx`, `mcp-app-bridge.ts`, `mcp-app-relay.ts`                                                                                            |
| Native incoming RPC allowlist  | `src-tauri/src/remote.rs`, `src-tauri/src/remote/method_catalog.rs`                                                                                                                                                                          |

## Hub hosting, sharing and adoption

- The Hub serves connections it can reach (`McpHub.hubConnects`) under its own address, on demand or wired by loading policy. Provider-only connections stay in their original provider configuration. Strict launches copy only an eligible provider alias and safe references. Keep resolved credentials and literal header values out of publications.
- Gateway inventory reports `access` as `on-demand`, `wired` or `provider`. Hub search reads indexed metadata. A Host-launched session keeps its wired connection names for its process lifetime. Wired calls follow the same approval policy (route `wired`) and result handling as gateway calls; a read-only child's `/mcp/ext` tool list holds only its read tools.
- Automatic stdio launches are session-local. Explicit owner sharing can select project scope or a shared process. Catalog cache keys include the effective launch folder (`host/mcp/hub/hub.ts`).
- Loading changes compare the current policy revision. Startup pins apply to the next provider launch. Revocation and connection disabling stay live.
- A provider-file connection is adopted once. A later change or removal in the file is reported on the connection and applied only when the owner asks.
- Server identity (`mcpServerIdentity`) ignores how a launcher is spelled, so two provider files that start the same server yield one connection.
- Every provider receives Hub servers. Claude Code, Codex and OpenCode take them from the startup configuration; ACP agents get each hosted server as a Host `ext-mcp` entry, minus servers the agent loads from its own configuration; Pi and Oh My Pi have no MCP transport and reach the gateway through the Host CLI. `wiresHostedMcp` reflects that wiring.
- Memory cap: each Hub child is measured as its whole process tree. A child over the limit on two consecutive samples is stopped like an idle child, restarts on its next call and is reported per connection; one spike is tolerated.

## Approvals and delegated children

- `mcpCallApproval` decides every Hub call from the session mode and the tool's access: Full access allows; a trusted read tool allows in every mode; Auto allows only when `VERIFIED_REVIEWERS` lists the provider for the mode its process was launched with (`launchPermissionMode`), and never for an app call; everything else asks the owner once per session, server and tool.
- Read access needs `readOnlyHint` without `destructiveHint`, and counts only for Hub-managed or user-level provider sources (`trustsToolAnnotations`). `ToolAccessPins` keeps a tool's first classification per session, so a later flip to read keeps asking.
- One prompt: provider handlers ask `harness_hub_tool_scope`; a `host` answer (a wired Hub tool matched by the launch's recorded server keys, or the gateway's MCP call) lets them allow natively outside plan turns. Any failed lookup keeps the provider prompt. In Claude Auto a permission request means Claude's reviewer wants a person, so that prompt stays.
- Full access never prompts anywhere, including generic ACP agents.
- Delegated children (`mcpDelegation`) get their parent's live wired servers intersected with the crew allowlist (`memberMcpHub`), a mode no wider than the parent's (`narrowerMode`), read tools only for advisors and chat-only children, and none of `CHILD_DENIED_MCP_ACTIONS`. Their approvals are keyed by the child session and name the child in the prompt.

## External access, OAuth and remote

- `/mcp` serves the local branch only for a direct ingress (`directLoopbackOrigin`); the tunnel ingress (public tunnels and the desktop TLS listener) and the phone listener are refused, and owner MCP RPCs do not treat a forwarded loopback peer as this computer.
- Authorization server: metadata at `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource[/mcp/<group>]`; `/oauth/register` (dynamic registration, public clients, https or loopback redirects), `/oauth/authorize` (PKCE S256, `resource`), `/oauth/consent` (page poll), `/oauth/token` (code and refresh), `/oauth/revoke` (RFC 7009). The issuer comes from the loopback origin or the configured public origin, never from `Host` or `X-Forwarded-*`. CORS only on metadata, registration and token, without credentials.
- Consent: the owner enters the match code the browser page shows and chooses project, scopes and duration. A consent is listed to owners only after its page showed the code. Consents expire quickly, are rate-limited, default to deny, lock after repeated wrong codes, and the first decision from any owner device wins. Scopes map to the existing grant groups and modes (`scopes.ts`).
- Tokens are opaque and stored hashed, bound to their resource, and resolve to the existing grant shape. Codes are single-use; refresh tokens rotate and reuse revokes the family. OAuth grants use the `oauth_` id prefix and share the token list and revoke RPC.
- Remote access: owner switch, off by default, persisted by the tunnels service. Only the tunnel ingress whose `Host` equals a live configured https public origin is admitted (`remoteMcpOrigin`), with OAuth tokens bound to that origin, the group routes only (never `/mcp/ext`) and `REMOTE_MCP_LIMITS`. The setting is read per request.
- Owner RPCs: `mcp.oauth.consents.list|decide`, `mcp.remote.status|set` (returns `enabled` and the public `/mcp` URLs). Capability `mcp.oauth.consents.v1`; push kind `mcp-consent` (consent id only) to phones that take approval pushes.

## Session sign-in requests

- Conversation action `mcp.signIn` (`HubExternalMcpTools.signIn`) creates one Host request per connection and sign-in scope (`McpSignInRequests`); a second request while one is open reports `waiting`. The session receives the state and the connection ID, never the address. External grants and delegated children cannot call it.
- Owner RPCs `mcp.oauth.pending.list|claim|dismiss`. The first claim wins and closes the request everywhere; a dismissal closes it on every device and the session must ask the owner before requesting again. A desktop claims in `relay` mode and finishes through the existing `mcp.oauth.start|complete` relay; a phone claims in `paste` mode and pastes the final callback address.
- The Host browser opens only as a fallback: nobody claimed within the fallback window and this computer's own desktop reported in-use heartbeats (`noteHostDesktop`).
- Capability `mcp.oauth.pending.v1`; push kind `mcp-signin` (request id only) to phones that take approval pushes.

## MCP Apps

- Session RPCs `sessions.mcpApp.callTool|readResource|modelContext` (capability `sessions.mcpApp.v1`, registered in `host/server/registry.ts`). The visual must belong to the session and carry its app record; the server always comes from that record.
- `callTool` reaches only app-visible tools of that server and follows `mcpCallApproval` with route `app`; a `confirm` result means the client asks the owner in its own dialog outside the frame and repeats with `confirmed`, which is remembered like a gateway approval. `readResource` reads only `ui://` resources. `modelContext` replaces the view's bounded context, labeled untrusted, and the next turn takes it.
- The desktop bridge also handles `ui/open-link` (http/https after user activation, `openExternal`), `ui/request-display-mode` (inline and fullscreen), host context changes, teardown and an in-flight limit. Mobile renders the same bridge through a relay WebView when the Host advertises the capability.

## Operations and limits

- Managed Hub definitions use the owner RPC `mcp.hub.servers` and the Host registry in `host/mcp/hub/managed-servers.ts`. Add stores a new definition, update and enablement require its revision, and remove requires the current revision and scope. The same RPC edits a connection adopted from a provider file (`host/mcp/hub/adopted-servers.ts`) by its id: `setEnabled`, `setSharing`, `reimport` and, once no provider file declares it, `remove`. Sessions reach every hosted connection through `/mcp/ext/<name>` (`host/mcp/hub/http.ts`) or the conversation tools.

- Outgoing native identifiers: `mcp_discover`, `mcp_add`, `mcp_set_enabled`, `claude_mcp_list` (returns `{ output, timedOut }`), `codex_mcp_list` (names and Codex `auth_status` only), `claude_mcp_add`, `claude_mcp_remove`, `mcp_provider_login`, `mcp_server_config_read`, `mcp_server_config_write`. Verify exact provider/scopes and current supported transport before showing actions.
- `mcp_set_enabled` in `src-tauri/src/mcp/enablement.rs` validates provider/scope/name/config path and expected enabled state. Codex and OpenCode update their native enabled fields; Claude Code updates the current project's `disabledMcpServers` list across same-name scopes. Unsupported provider toggles stay unavailable. The shared locked writer lives in `src-tauri/src/mcp/config.rs`; the add form is `src/features/settings/ui/McpAddServer.tsx`.
- Incoming owner RPCs: `mcp.tokens.create`, `mcp.tokens.list` (also returns `oauthClients`), `mcp.tokens.revoke` (an `oauth_` id revokes an OAuth grant), `mcp.hub.loading.get` (also returns the secret-free hub inventory: name, kind, sources, aliases, signed-in; never command, env, url or headers; plus `memoryLimitBytes` and `memoryStops` when a connection in view was stopped for memory), `mcp.hub.loading.set` (hub loading policy, refuses writes while the file is corrupt). Keep owner-device credential, project/tool group/read-write bounds and expiry enforcement in the Host.
- Preserve current grant defaults and validation in source, including memory-only one-shot secret display and no secret in history. Unknown create outcome is not proof that nothing was issued.
- Follow current source for runtime-logs read-only scopes; do not silently widen an existing grant to resolve an empty tool group.
- Search/reveal text families include MCP connections, providers/scopes, Configured, Sign in, Show config, External MCP access, expiry and revoke. Use actual translation calls.
- Mobile answers OAuth consents and session sign-in requests and renders MCP Apps; it has no MCP server management. Before adding a mobile management surface, inspect actual mobile routes and permission contracts.

- Host-held OAuth for HTTP servers: owner RPCs `mcp.oauth.start|status|complete|cancel|signOut` (`host/mcp/hub/oauth/`, UI in `hooks/useMcpHub.ts`). Cancellation matches the pending OAuth state and preserves saved credentials. The server URL comes from the Host inventory; credentials live only in the encrypted secrets vault, the index holds no secret. A signed-in http server is hosted by the Hub like a stdio one. Only an explicit cancel ends an attempt whose page is open in the browser; leaving the view does not. Tests: `host/mcp/hub/oauth/oauth.test.ts`.
- Session inventory: `mcp.list` rechecks provider files and reports metadata for effective connections within the project and crew scope, including disabled and provider-only connections.
- Session drift: `mcp.apply` reimports a changed provider-file connection or forgets one whose entry was removed, using the Host's current revision.
- Session enablement: `mcp.setEnabled` changes the Hub connection's enabled state in its owning scope.
- Session connection approval: `mcp.connection.authorize` uses one-time native approval for the effective connection and scope unless the Host session is Full access. The Host revalidates the connection before writing. Connection management actions are session-only.
- Server details request `mcp.oauth.status` with `profileFor` for one signed-in HTTP server. The Host reads only the declared MCP profile tool and returns a display label using the same project or inherited OAuth login. Inventory and routine status reads do not fetch profiles. Provider CLI sign-ins retain their separate identity.
- Per-file configuration editor: native `mcp_server_config_read` and `mcp_server_config_write` (`src-tauri/src/mcp/server_config.rs`), used by `McpServerConfigEditor.tsx`. The write is refused when the file changed on disk after it was read.
- Remote provider files: `src/features/settings/model/mcpConfigTarget.ts` calls owner RPC `mcp.config.call` (`host/mcp/native-config.ts`). The Host resolves the registered project and delegates supported operations to the owning computer's desktop runtime (`src-tauri/src/mcp/remote_config.rs`). Use the bycoda Host's OAuth flow for remote sign-in.
- Project credentials: `src/features/settings/ui/McpProjectCredentials.tsx` issues owner RPCs through `src/features/settings/hooks/useMcpHub.ts`. `host/mcp/hub/project-credentials.ts` stores HTTP headers and stdio environment values in the owning Host's vault, scoped by project and server. Settings receives credential status without values.

## Settings and provider configuration contracts

- Global discovery uses `globalOnly` on the selected computer. Project uses the project's owning computer and Host. Keep discovery caches scoped by computer and project. Claude enablement remains project-only. Global Codex/OpenCode writes retain exact config identity.
- Remote provider configuration runs on the owning computer's desktop runtime. With a reachable Host, keep hub inventory, project credentials and bycoda OAuth available when the remote provider configuration runtime is unavailable.
- Preserve exact provider/scope/name/config identity and applicable local-only picker restrictions. Same-name Claude health is not independently verified per-scope health.
- `mcp_discover` returns `{ connections, warnings }`: a missing file configures nothing, but an existing unreadable or malformed one is a warning (path plus a content-free reason) that the list, picker and empty state must show instead of "no servers". Unchanged settled files are parsed once (`src-tauri/src/mcp/config_read.rs`, keyed by path, mtime and size).
- Configured/Disabled are configuration evidence; do not relabel them Connected from a saved file or unsupported health probe.
- Continuous rendering reveals cached full-array matches, preserving search, focus, expanded rows and scroll; it must not add network pages or repeat discovery/health per batch.
- Add/login/remove/config actions retain explicit intent, native confirmation/scope selection, validation, locked write/merge protection, duplicate guards and draft recovery.
- JSON/JSONC configuration edits preserve unrelated comments, property order and line endings through `src-tauri/src/mcp_jsonc.rs`. Resolve the existing symlink target, retain permissions, revalidate identity/content before publication, and keep recovery candidates after an uncertain native replacement. Invalid or duplicate-key configuration is never silently rewritten.
- The owner-only connection test uses a fresh handshake in the selected Host/project scope and does not call a tool.
- Built-in group attachment evidence comes from an authenticated session's MCP tool-list request. Keep the observed time separate from the current grant status. Settings reads do not start a server or send a verification request.
- Gateway results preserve bounded structured content and image parts with the untrusted result envelope. Direct stdio routes retain session, project, crew and loading policy scope.
- Secrets appear once in guarded memory, are absent from list results and stored hashed by the Host. Preserve loopback/header/env-var examples and private error handling.
- Unknown create outcome blocks blind resubmission until reconciled; revoke changes local state only on confirmed success. Retain expired/revoked history and last-good data after failed reads.

## Focused checks

Start with colocated `mcpSettingsCache`, `mcp`, `McpSettings` and `ExternalMcpAccess` tests, Host token/auth/proxy tests, and Rust config tests for native changes. Browser sources include `tests/browser/settings/external-mcp.spec.ts` and Settings subview/layout scenarios; inspect their separate configs/ports.

Exercise full-array search with bounded continuous rendering, provider/scope identity, raw CLI health provenance, mixed auth capability, known/unknown-scope removal, JSON add validation, stale discovery, memory-only secret close/reopen, expiry while focused, unknown create and rejected/false revoke. Use isolated config/token stores; UI fixtures do not prove native CLI or authenticated Host behavior.

Per area:

- Approvals and children: `host/mcp/hub/approval-policy.test.ts`, `host/conversation/conversation-external-mcp-tools.test.ts`, `host/mcp/hub/member-hub.test.ts`, `host/child-backend-tools.test.ts`, `src/integrations/harness/core/conversationToolsBridge.test.ts`, `acp.test.ts`, `externalMcpLaunch.test.ts`, `bridgedLaunch.test.ts`, `src/integrations/harness/providers/generic-acp/genericAcpAdapter.test.ts` and the Claude, Codex and OpenCode live tests; Rust `src-tauri/src/conversation_tools_bridge/owner_approval.rs`.
- Gate, OAuth server and remote access: `host/mcp/mcp-http.test.ts`, `host/mcp/oauth-server/oauth-server.test.ts`, `registration.test.ts`, `remote-access.test.ts`, `host/tunnels/tunnels-remote-mcp.test.ts`, `src/features/settings/ui/ExternalMcpConsents.test.ts`, `ExternalMcpRemoteAccess.test.ts`; Rust allowlist tests in `src-tauri/src/remote/method_catalog.rs`.
- Session sign-in requests: `host/mcp/hub/oauth/sign-in-requests.test.ts`, `host/push/push-mcp-signin.test.ts`, `src/features/settings/hooks/useMcpSignInRequests.test.ts`, `src/features/settings/ui/McpSignInRequests.test.ts`.
- MCP Apps: `host/mcp/hub/app-requests.test.ts`, `app-model-context.test.ts`, `app-resource.test.ts`, `src/features/sessions/model/mcpAppBridge.test.ts`, `tests/browser/chat/inline-visuals.spec.ts`.
- Memory cap: `host/mcp/hub/rss.test.ts`, `hub-capacity.test.ts`, `tests/browser/settings/mcp-servers.spec.ts`.
- Mobile (inside `mobile/`): `mobile/src/features/mcp-requests/` and `mobile/src/features/workspace/` MCP app tests.
