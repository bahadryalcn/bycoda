import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { buildBatchSettleCommands, type SessionLifecycleState } from "./SessionBulkBar";

const LABELS = {
  settle: "Settle",
  unsettle: "Un-settle",
  cancelSettle: "Cancel settle",
};

function makeSession(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    cwd: "/workspace/project",
    harness: "codex",
    model: "gpt-5",
    runtimeMode: "supervised",
    title: id,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("buildBatchSettleCommands", () => {
  it("returns empty commands when no selected sessions are eligible", () => {
    const run = vi.fn(async () => {});
    const result = buildBatchSettleCommands([makeSession("draft-1", { draft: true })], {
      canSettle: (s) => !s.draft,
      stateOf: () => "active",
      run,
      labels: LABELS,
    });
    expect(result).toEqual({});
  });

  it("offers only Settle for active sessions and runs with undo=false", async () => {
    const run = vi.fn(async () => {});
    const s1 = makeSession("s1");
    const s2 = makeSession("s2");
    const result = buildBatchSettleCommands([s1, s2], {
      canSettle: () => true,
      stateOf: () => "active",
      run,
      labels: LABELS,
    });
    expect(result.settle?.label).toBe("Settle");
    expect(result.settle?.settled).toBe(false);
    expect(result.unsettle).toBeUndefined();
    await result.settle?.run();
    expect(run).toHaveBeenCalledExactlyOnceWith([s1, s2], false);
  });

  it("offers only Un-settle for settled sessions and runs with undo=true", async () => {
    const run = vi.fn(async () => {});
    const s1 = makeSession("s1");
    const s2 = makeSession("s2");
    const result = buildBatchSettleCommands([s1, s2], {
      canSettle: () => true,
      stateOf: () => "settled",
      run,
      labels: LABELS,
    });
    expect(result.settle).toBeUndefined();
    expect(result.unsettle?.label).toBe("Un-settle");
    expect(result.unsettle?.settled).toBe(true);
    await result.unsettle?.run();
    expect(run).toHaveBeenCalledExactlyOnceWith([s1, s2], true);
  });

  it("labels Cancel settle when every non-active target is settling", async () => {
    const run = vi.fn(async () => {});
    const s1 = makeSession("s1");
    const s2 = makeSession("s2");
    const result = buildBatchSettleCommands([s1, s2], {
      canSettle: () => true,
      stateOf: () => "settling",
      run,
      labels: LABELS,
    });
    expect(result.settle).toBeUndefined();
    expect(result.unsettle?.label).toBe("Cancel settle");
    await result.unsettle?.run();
    expect(run).toHaveBeenCalledExactlyOnceWith([s1, s2], true);
  });

  it("offers both Settle and Un-settle for mixed selections, targeting only each subset", async () => {
    const run = vi.fn(async () => {});
    const active = makeSession("a1");
    const settled = makeSession("s1");
    const settling = makeSession("s2");
    const skipped = makeSession("archived", { archived: true });
    const states: Record<string, SessionLifecycleState> = {
      a1: "active",
      s1: "settled",
      s2: "settling",
      archived: "active",
    };
    const result = buildBatchSettleCommands([active, settled, settling, skipped], {
      canSettle: (s) => !s.archived,
      stateOf: (s) => states[s.id],
      run,
      labels: LABELS,
    });
    expect(result.settle?.label).toBe("Settle");
    expect(result.unsettle?.label).toBe("Un-settle");
    await result.settle?.run();
    expect(run).toHaveBeenLastCalledWith([active], false);
    await result.unsettle?.run();
    expect(run).toHaveBeenLastCalledWith([settled, settling], true);
  });
});
