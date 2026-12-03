import { asRecord } from "../../../shared/lib/records";
import type { Block } from "./session";
import { needsApproval, toolCallState } from "./transcriptActivity";

/** A call that wrote to another coding session, as its transcript row shows it. */
export type SessionWriteCall = { action: "message" | "start" } & (
  | { phase: "working" }
  | { phase: "sent"; delivery: "steered" | "queued" | "started"; sessionId: string }
);

const TOOL = /^(?:mcp__)?bycoda-conversation(?:__|:)conversation_sessions_(message|start)$/i;

function parsedRecord(detail: string | undefined) {
  try {
    return asRecord(JSON.parse(detail ?? ""));
  } catch {
    return undefined;
  }
}

/**
 * Reads `sessions.message` (answered inside a write receipt) and `sessions.start` calls.
 * Undefined for every other block and for a call that failed, is uncertain, waits for
 * approval or left no readable result: those keep the ordinary tool row.
 */
export function sessionWriteCall(block: Block): SessionWriteCall | undefined {
  if (block.role !== "tool") return undefined;
  // The row's label is words; the preview keeps the tool's own name.
  const action = [block.tool?.preview?.title, block.tool?.title, block.tool?.kind, block.text]
    .map((value) => value?.trim().match(TOOL)?.[1]?.toLowerCase())
    .find(Boolean) as SessionWriteCall["action"] | undefined;
  if (!action) return undefined;
  const state = toolCallState(block);
  if (needsApproval(block) || state === "rejected") return undefined;
  // A running call's detail is its request, never a result.
  if (state === "pending") return { action, phase: "working" };
  const value = parsedRecord(block.tool?.detail);
  if (value?.state === "pending") return { action, phase: "working" };
  if (value?.state !== undefined && value.state !== "completed") return undefined;
  const result = value?.state ? asRecord(value.result) : value;
  const { delivery, sessionId } = result ?? {};
  if (delivery !== "steered" && delivery !== "queued" && delivery !== "started") return undefined;
  if (typeof sessionId !== "string" || !sessionId) return undefined;
  return { action, phase: "sent", delivery, sessionId };
}
