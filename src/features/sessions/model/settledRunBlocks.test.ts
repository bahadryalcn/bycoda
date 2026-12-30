import { describe, expect, it } from "vitest";
import { delegatedDockAgents, delegatedFailureText, delegatedStatus } from "./delegatedAgents";
import { delegatedCardBlock } from "./delegatedCards";
import { sessionNeedsInput, type Block, type Session } from "./session";
import { settledRunBlocks } from "./settledRunBlocks";

const big = "x".repeat(200_000);
const tool = (id: string, status: string, extra: Partial<Block> = {}): Block => ({
  id,
  role: "tool",
  text: `Run ${id}`,
  tool: { kind: "execute", title: `Run ${id}`, status, detail: big, callId: id },
  ...extra,
});
const child = (blocks: Block[]): Session =>
  ({
    id: "child",
    cwd: "/p",
    harness: "codex",
    model: "m",
    title: "Check the build",
    blocks,
    modelSettings: {
      delegationParent: JSON.stringify({
        parentSessionId: "parent",
        runId: "run",
        kind: "subagent",
        model: "m",
        startedAt: 1,
      }),
    },
  }) as unknown as Session;
const user = (id: string, extra: Partial<Block> = {}): Block => ({
  id,
  role: "user",
  text: `Brief ${id}`,
  startedAt: 1_000,
  durationMs: 5_000,
  ...extra,
});
const prose = (id: string, text: string): Block => ({ id, role: "assistant", text });

/** What the transcript card shows: its steps are only counted, so their text is not compared. */
function shown(session: Session) {
  const card = delegatedCardBlock(session);
  return {
    dock: delegatedDockAgents([session], undefined),
    status: delegatedStatus(session),
    failure: delegatedFailureText(session),
    needsInput: sessionNeedsInput(session),
    text: card.text,
    tool: card.tool,
    run: { ...card.agentRun, steps: undefined },
    calls: card.agentRun?.steps
      .filter((step) => step.kind === "tool")
      .map(({ id, text, toolKind, status }) => ({ id, text, toolKind, status })),
  };
}

describe("settledRunBlocks", () => {
  const runs: Record<string, Block[]> = {
    finished: [
      user("u1"),
      prose("a1", "Looking"),
      tool("t1", "completed"),
      tool("t2", "failed"),
      prose("a2", "The report"),
    ],
    "second round": [
      user("u1"),
      tool("t1", "failed"),
      prose("a1", "First report"),
      user("u2"),
      tool("t2", "completed"),
      user("steer", { continuationOf: "u2" }),
      tool("t3", "completed"),
      prose("a2", "Second report"),
    ],
    "ended on a call": [user("u1"), prose("a1", "Starting"), tool("t1", "completed")],
    stopped: [user("u1", { turnOutcome: "stopped" }), tool("t1", "stopped")],
    failed: [
      user("u1"),
      tool("t1", "completed"),
      { id: "e", role: "system", text: "The provider refused the request", notice: "error" },
    ],
    "failed before an undelivered message": [
      user("u1"),
      tool("t1", "completed"),
      { id: "e", role: "system", text: "The provider refused the request", notice: "error" },
      user("steer", { draft: true, followUpDelivery: "uncertain" }),
    ],
    "approval left open": [
      user("u1"),
      tool("t1", "pending", { role: "approval", approval: { requestId: 4 } }),
      user("u2"),
      prose("a1", "Went on without it"),
    ],
    "no user turn": [tool("t1", "completed"), prose("a1", "Report")],
  };

  it.each(Object.entries(runs))("keeps what the rows of a run show: %s", (_name, blocks) => {
    expect(shown(child(settledRunBlocks(blocks)))).toEqual(shown(child(blocks)));
  });

  it("drops tool output, previews and nested trails, and the calls of earlier rounds", () => {
    const blocks = [
      user("u1"),
      tool("old", "completed"),
      user("u2"),
      tool("t1", "completed", {
        agentRun: {
          name: "inner",
          steps: [{ id: "s", kind: "tool", text: "inner", output: big }],
        },
      }),
      prose("a1", big),
      prose("a2", "Report"),
    ];
    const kept = settledRunBlocks(blocks);
    expect(kept.map((block) => block.id)).toEqual(["u1", "u2", "t1", "a2"]);
    expect(JSON.stringify(kept).length).toBeLessThan(2_000);
    // The Host's own snapshot is never edited.
    expect(blocks[3].tool?.detail).toBe(big);
  });
});
