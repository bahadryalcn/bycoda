import { describe, expect, it } from "vitest";
import type { Block } from "../../sessions";
import { turnOutcome } from "./turnOutcome";

const block = (id: string, role: Block["role"], extra: Partial<Block> = {}): Block => ({
  id,
  role,
  text: id,
  ...extra,
});
const turn = { runId: "run-1", blockId: "ask" };
const host = (blocks: Block[], extra: { status?: string; runId?: string } = {}) =>
  ({
    status: "idle",
    runId: "run-1",
    ...extra,
    session: { blocks },
  }) as Parameters<typeof turnOutcome>[0];

describe("turnOutcome", () => {
  it("waits until the message is shown and its run ends", () => {
    expect(turnOutcome(host([]), turn)).toBeUndefined();
    expect(turnOutcome(host([block("ask", "user")], { status: "running" }), turn)).toBeUndefined();
  });

  it("reports a finished turn, also when the next one already runs", () => {
    const blocks = [block("ask", "user"), block("done", "assistant")];
    expect(turnOutcome(host(blocks), turn)).toBe("completed");
    expect(
      turnOutcome(
        host([...blocks, block("next", "user"), block("e", "system", { notice: "error" })], {
          status: "running",
          runId: "run-2",
        }),
        turn,
      ),
    ).toBe("completed");
  });

  it("includes messages that joined the turn", () => {
    const blocks = [
      block("ask", "user"),
      block("more", "user", { continuationOf: "ask" }),
      block("e", "system", { notice: "error" }),
    ];
    expect(turnOutcome(host(blocks), turn)).toBe("failed");
    expect(turnOutcome(host([...blocks, block("done", "assistant")]), turn)).toBe("completed");
  });

  it("reports a stopped or interrupted turn", () => {
    const stopped = block("stop", "system", { text: "Stopped by you." });
    expect(turnOutcome(host([block("ask", "user"), stopped]), turn)).toBe("cancelled");
    expect(turnOutcome(host([block("ask", "user")], { status: "interrupted" }), turn)).toBe(
      "cancelled",
    );
  });
});
