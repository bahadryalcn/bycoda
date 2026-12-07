import {
  voiceDesktopInputAction,
  voiceGlobalToolAllowed,
  voiceThreadToolAllowed,
} from "../../src/shared/model/voiceToolScope";
import { roomManagementToolAllowed } from "../assistant/management/assistant-management-dispatch";
import { isRoomOnlyConversationAction } from "../conversation/conversation-tools";
import { isLiveStreamConversationTool } from "../live-stream/tools";
import { voiceToolCatalog } from "./voice-tools";

/** The verified context a voice tool list or call runs in. */
export type VoiceToolScope = { projectId?: string; threadId?: string; sessionId?: string };

/** Mirrors the call path of each scope so a listed tool is never rejected at call time:
 * global thread -> `voiceGlobalToolAllowed`; project thread without a session -> the
 * desktop's thread routing (`voiceThreadToolAllowed`, else it demands a focused session)
 * and the Room management gate; a focused session keeps its own gates except Room-only
 * conversation actions. With both identities present, discovery follows the same source
 * selection as voice calls. Going live stays an owner action outside voice. */
export function voiceToolAllowedInScope(
  tool: { family: string; action: string },
  scope: VoiceToolScope,
) {
  if (tool.family === "conversation" && isLiveStreamConversationTool(tool.action)) return false;
  if (!scope.projectId) return voiceGlobalToolAllowed(tool.family, tool.action);
  if (
    scope.sessionId === undefined ||
    (scope.threadId !== undefined &&
      voiceThreadToolAllowed(tool.family, tool.action) &&
      !(tool.family === "conversation" && voiceDesktopInputAction(tool.action)))
  )
    return scope.threadId === undefined
      ? true
      : voiceThreadToolAllowed(tool.family, tool.action) &&
          ((tool.family === "conversation" && tool.action === "desktop.status") ||
            roomManagementToolAllowed(tool.family, tool.action, scope.projectId));
  return tool.family !== "conversation" || !isRoomOnlyConversationAction(tool.action);
}

/** Global discovery also lists project tools, marked `requiresProject`, so the model can find
 * them and call them with an explicit visible project; the call path re-verifies that target. */
export function voiceToolsForScope(scope: VoiceToolScope) {
  return voiceToolCatalog().flatMap((tool) =>
    voiceToolAllowedInScope(tool, scope)
      ? [tool]
      : !scope.projectId &&
          voiceToolAllowedInScope(tool, { projectId: "explicit-project-required", threadId: "" })
        ? [{ ...tool, requiresProject: true as const }]
        : [],
  );
}
