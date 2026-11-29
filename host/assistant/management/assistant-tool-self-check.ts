import type { AssistantProfilePatch } from "../../../src/shared/model/host-contracts/assistant";
import { voiceToolCatalog } from "../../voice/voice-tools";
import { lastVoiceToolFailure } from "../../voice/voice-tool-last-error";
import {
  voiceToolAllowedInScope,
  voiceToolsForScope,
  type VoiceToolScope,
} from "../../voice/voice-tool-scope";
import { roomManagementToolAllowed } from "./assistant-management-dispatch";
import { assistantCriticalApprovalRequired } from "./assistant-permissions";

const PAGE_SIZE = 25;

type SelfCheckPorts = { createEpic?: unknown; replanEpic?: unknown; quickNotes?: unknown };

/** Host ports a few tools depend on; every other tool has no port of its own to check. */
export function roomToolPortPresent(ports: SelfCheckPorts, action: string): boolean {
  if (action === "epics.create") return !!ports.createEpic;
  if (action === "epics.replan") return !!ports.replanEpic;
  if (/^notes\.(create|update|delete)$/.test(action)) return !!ports.quickNotes;
  return true;
}

type Entry = {
  family: string;
  action: string;
  allowed: boolean;
  requiresProject: boolean;
};

/**
 * Read-only status of tools, 25 per page. It runs no tool and opens no capture; it combines the
 * existing gates, the critical-approval policy and port presence with the last failure code the
 * Host logged for the tool in this project scope. `voiceScope` selects the voice call path's
 * own list and predicate (global voice thread); without it the Room dispatcher gate is used.
 */
export function roomToolSelfCheck(
  input: Record<string, unknown>,
  projectId: string | undefined,
  state: {
    profile: Pick<AssistantProfilePatch, "criticalExclusions">;
    ports: SelfCheckPorts;
    voiceScope?: VoiceToolScope;
  },
) {
  const entries: Entry[] = state.voiceScope
    ? voiceToolsForScope(state.voiceScope).map((tool) => ({
        family: tool.family,
        action: tool.action,
        allowed: voiceToolAllowedInScope(tool, state.voiceScope!),
        requiresProject: "requiresProject" in tool,
      }))
    : voiceToolCatalog().map((tool) => {
        const allowed = roomManagementToolAllowed(tool.family, tool.action, projectId);
        return {
          family: tool.family,
          action: tool.action,
          allowed,
          requiresProject:
            !projectId &&
            !allowed &&
            roomManagementToolAllowed(tool.family, tool.action, "explicit-project-required"),
        };
      });
  const offset = input.cursor === undefined ? 0 : Number(input.cursor);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > entries.length)
    throw new Error("Invalid Room self-check cursor.");
  const tools = entries.slice(offset, offset + PAGE_SIZE).map((entry) => {
    const lastError = lastVoiceToolFailure(entry.family, entry.action, projectId);
    return {
      id: `${entry.family}:${entry.action}`,
      allowed: entry.allowed,
      requiresProject: entry.requiresProject,
      approvalRequired: assistantCriticalApprovalRequired(state.profile, {
        action: entry.action,
        input: {},
      }),
      portPresent: roomToolPortPresent(state.ports, entry.action),
      ...(lastError ? { lastError } : {}),
    };
  });
  return {
    tools,
    total: entries.length,
    nextCursor: offset + PAGE_SIZE < entries.length ? String(offset + PAGE_SIZE) : null,
  };
}
