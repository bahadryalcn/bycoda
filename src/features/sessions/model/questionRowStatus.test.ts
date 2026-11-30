import { describe, expect, it } from "vitest";
import { applyHarnessEvent, stopStreaming } from "../../../integrations/harness/core/apply";
import type { HarnessEvent } from "../../../integrations/harness/core/types";
import {
  DELEGATION_PARENT_KEY,
  type DelegationParent,
} from "../../../shared/model/host-contracts/delegation";
import { withOtherWindowAgents } from "../../../app/workspace/derived/useSessionStatusSets";
import { sessionRowStatusKind } from "../ui/SessionRowStatus";
import { markTurnInterrupted } from "./inFlight";
import { liveAgentsFromSessions } from "./liveAgents";
import { newSession, sessionNeedsInput, type Session } from "./session";

const ASK: HarnessEvent = {
  type: "question.asked",
  requestId: 7,
  questions: [
    {
      id: "q1",
      prompt: "Commit these files?",
      multiSelect: false,
      allowCustom: false,
      options: [{ id: "yes", label: "Yes" }],
    },
  ],
};

function running(): Session {
  const session = newSession("claude", "/repo");
  session.title = "claude · Commit";
  session.blocks = [{ id: "u1", role: "user", text: "commit", startedAt: 1_000 }];
  return { ...session, busy: true };
}

const asked = () => applyHarnessEvent(running(), ASK);

/**
 * What the sidebar shows for one local session: the row's status from the set the shell
 * builds with `sessionNeedsInput`, the live-agent summary that picks the label, and what a
 * second window would take from that summary.
 */
function row(session: Session) {
  const agent = liveAgentsFromSessions([session])[0];
  const kind = sessionRowStatusKind({
    needsApproval: sessionNeedsInput(session),
    busy: !!session.busy,
    opening: false,
    done: false,
    draft: false,
  });
  const other = withOtherWindowAgents(
    { busy: new Set(), approval: new Set(), waits: new Map() },
    agent ? [{ ...agent, id: "elsewhere" }] : [],
  );
  return {
    kind,
    inputKind: agent?.inputKind,
    otherWindowAsks: other.approval.has("elsewhere"),
  };
}

describe("a session row says Question only while the owner can answer it", () => {
  it("shows a real open question", () => {
    expect(row(asked())).toEqual({ kind: "input", inputKind: "question", otherWindowAsks: true });
  });

  it.each([
    ["answered", { decision: "answered", reply: { kind: "answered", answers: { q1: ["yes"] } } }],
    ["rejected", { decision: "skipped" }],
    ["cancelled", { decision: "cancelled" }],
  ] as const)("clears a question that was %s", (_, resolution) => {
    const session = applyHarnessEvent(asked(), {
      type: "question.resolved",
      requestId: 7,
      ...resolution,
    } as HarnessEvent);
    expect(session.pendingQuestion).toBeUndefined();
    expect(row(session)).toEqual({ kind: "working", inputKind: undefined, otherWindowAsks: false });
  });

  it("does not ask again while the owner's answer is on its way", () => {
    const session = applyHarnessEvent(asked(), {
      type: "question.updated",
      requestId: 7,
      delivery: "sending",
    });
    expect(session.pendingQuestion?.delivery).toBe("sending");
    // The shell's own set already excluded it; the summary other windows read did not.
    expect(row(session)).toEqual({ kind: "working", inputKind: undefined, otherWindowAsks: false });
  });

  it("clears the question when the owner stops the turn", () => {
    const session = stopStreaming(asked());
    expect(row(session)).toEqual({ kind: "idle", inputKind: undefined, otherWindowAsks: false });
  });

  it("clears the question when a restart seals the turn", () => {
    const session = markTurnInterrupted(asked());
    expect(session.pendingQuestion).toBeUndefined();
    expect(row(session).kind).not.toBe("input");
  });

  it("keeps holding the chat when a failed turn leaves an answer unconfirmed", () => {
    const sending = applyHarnessEvent(asked(), {
      type: "question.updated",
      requestId: 7,
      delivery: "sending",
    });
    // The Host settles an errored turn this way: the card stays and says what is unconfirmed.
    // The Host also reads this rule, so no agent message may start a turn here by itself.
    const session = stopStreaming(sending, Date.now(), true, "failed");
    expect(session.pendingQuestion?.delivery).toBe("unknown");
    expect(sessionNeedsInput(session)).toBe(true);
    expect(row(session)).toEqual({ kind: "input", inputKind: "question", otherWindowAsks: true });
  });

  it("keeps a failed answer that the owner can retry", () => {
    const session = applyHarnessEvent(asked(), {
      type: "question.updated",
      requestId: 7,
      delivery: "failed",
      error: "offline",
    });
    expect(row(session)).toEqual({ kind: "input", inputKind: "question", otherWindowAsks: true });
  });

  it("labels an approval as an approval while an answer is on its way", () => {
    const session: Session = {
      ...applyHarnessEvent(asked(), {
        type: "question.updated",
        requestId: 7,
        delivery: "sending",
      }),
      blocks: [
        { id: "u1", role: "user", text: "commit", startedAt: 1_000 },
        { id: "a1", role: "approval", text: "git commit", approval: { requestId: 3 } },
      ],
    };
    expect(row(session)).toMatchObject({ kind: "input", inputKind: "approval" });
  });

  it("leaves a subagent's question to the subagent chat, not a row of its own", () => {
    const link: DelegationParent = {
      parentSessionId: "parent-1",
      runId: "run-1",
      kind: "subagent",
      model: "claude:sonnet",
      startedAt: 2_000,
    };
    const child: Session = {
      ...asked(),
      id: "child-1",
      modelSettings: { [DELEGATION_PARENT_KEY]: JSON.stringify(link) },
    };
    expect(liveAgentsFromSessions([child])).toEqual([]);
  });
});
