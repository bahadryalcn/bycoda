import { describe, expect, it } from "vitest";
import { extractToolPreview, titleFromToolInput } from "../../../integrations/harness/core/preview";
import type { Block } from "./session";
import { sessionWriteCall } from "./sessionWriteCall";

/** The block a provider records for an action called through the generic conversation tool. */
function block(action: string, result: unknown, status = "completed"): Block {
  const name = "mcp__bycoda-conversation__conversation_tools_call";
  const input = { id: `conversation:${action}`, input: { requestId: "r" } };
  const preview = extractToolPreview(
    { title: name, name, kind: "other", rawInput: input },
    { title: name, name, kind: "other", rawInput: input },
  );
  return {
    id: "call",
    role: "tool",
    text: titleFromToolInput(name, "other", input),
    tool: {
      kind: "other",
      status,
      preview,
      ...(result === undefined
        ? {}
        : { detail: typeof result === "string" ? result : JSON.stringify(result) }),
    },
  };
}

const receipt = (state: string, delivery?: string) => ({
  requestId: "r",
  state,
  ...(delivery ? { result: { delivery, sessionId: "target", messageId: "m" } } : {}),
});

describe("calls that write to another session", () => {
  it.each(["steered", "queued"])("reads a %s message out of its receipt", (delivery) => {
    expect(sessionWriteCall(block("sessions.message", receipt("completed", delivery)))).toEqual({
      action: "message",
      phase: "sent",
      delivery,
      sessionId: "target",
    });
  });

  it("reads a started session, which has no receipt around it", () => {
    expect(
      sessionWriteCall(block("sessions.start", { delivery: "started", sessionId: "new" })),
    ).toEqual({ action: "start", phase: "sent", delivery: "started", sessionId: "new" });
  });

  it("is working while the call runs, whatever its detail holds, and while the receipt waits", () => {
    expect(sessionWriteCall(block("sessions.message", "request text", "running"))).toEqual({
      action: "message",
      phase: "working",
    });
    expect(sessionWriteCall(block("sessions.start", undefined, "in_progress"))).toEqual({
      action: "start",
      phase: "working",
    });
    expect(sessionWriteCall(block("sessions.message", receipt("pending")))).toEqual({
      action: "message",
      phase: "working",
    });
  });

  it("leaves failed, uncertain, unreadable and approval-waiting calls to the ordinary row", () => {
    for (const call of [
      block("sessions.message", { ...receipt("failed"), error: "No such session." }),
      block("sessions.message", receipt("uncertain", "queued")),
      block("sessions.message", receipt("completed")),
      block("sessions.message", "not json"),
      block("sessions.message", undefined),
      block("sessions.start", "Refused", "failed"),
      { ...block("sessions.start", undefined), approval: { requestId: 1 } },
      block("sessions.read", { delivery: "queued", sessionId: "target" }),
    ])
      expect(sessionWriteCall(call)).toBeUndefined();
  });

  it("ignores another server's tool of the same name", () => {
    expect(
      sessionWriteCall({
        id: "other",
        role: "tool",
        text: "other-server:conversation_sessions_message",
        tool: { status: "completed", detail: JSON.stringify(receipt("completed", "queued")) },
      }),
    ).toBeUndefined();
  });
});
