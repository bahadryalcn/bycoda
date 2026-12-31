import { hubGatewayTools } from "../mcp/hub/external-tools";
import type { McpHub } from "../mcp/hub/hub";
import type { AssistantThreadPrincipal } from "../sessions/session-authority";
import type { ConversationDesktopRelay } from "./conversation-desktop-relay";
import {
  conversationExternalMcp,
  isExternalMcpTool,
  isMcpConnectionTool,
  isMcpSignInTool,
  type ExternalMcpCallContext,
} from "./conversation-external-mcp-tools";
import type { GlobalManagementPrincipal } from "./conversation-management-tools";

type ExternalMcpCallContextWithSignal = ExternalMcpCallContext & { signal?: AbortSignal };

/**
 * MCP actions for an assistant thread (voice and the Room). A thread has no runtime mode, so
 * every call and connection change keeps the native owner approval. Without a project it
 * reaches user-level connections only.
 */
export async function callThreadExternalMcp(
  dependencies: { mcpHub: McpHub; conversationDesktop: ConversationDesktopRelay },
  action: string,
  input: Record<string, unknown>,
  principal: AssistantThreadPrincipal | GlobalManagementPrincipal,
  cwd: string | undefined,
  authorized: () => boolean | Promise<boolean>,
  signal?: AbortSignal,
  onlyIfReads?: boolean,
): Promise<unknown> {
  if (!isExternalMcpTool(action) && !isMcpSignInTool(action) && !isMcpConnectionTool(action))
    throw new Error("Unsupported MCP operation.");
  // An assistant thread is never a delegated child.
  const callContext: ExternalMcpCallContextWithSignal = {
    principal,
    cwd,
    authorized,
    delegation: async () => undefined,
    ...(signal ? { signal } : {}),
    ...(onlyIfReads ? { onlyIfReads } : {}),
  };
  return conversationExternalMcp(
    dependencies.mcpHub,
    () => hubGatewayTools(dependencies.mcpHub),
    dependencies.conversationDesktop,
  ).call(action, input, callContext);
}
