import { describe, expect, it } from "vitest";
import { sessionRowStatusKind, type SessionRowStatusInput } from "./SessionRowStatus";

const base: SessionRowStatusInput = {
  needsApproval: false,
  busy: false,
  opening: false,
  done: false,
  draft: false,
};
const wait = { kind: "delegated", count: 1 } as const;
const kind = (patch: Partial<SessionRowStatusInput>) => sessionRowStatusKind({ ...base, ...patch });

describe("sessionRowStatusKind", () => {
  it("ranks failed > interrupted > input > working > waiting > opening > done > draft > idle", () => {
    expect(kind({ issue: "failed", busy: true, wait })).toBe("failed");
    expect(kind({ issue: "retrying" })).toBe("retrying");
    expect(kind({ interrupted: true, wait, done: true })).toBe("interrupted");
    expect(kind({ needsApproval: true, busy: true, wait })).toBe("input");
    expect(kind({ busy: true })).toBe("working");
    expect(kind({ busy: true, wait, done: true, opening: true })).toBe("waiting");
    expect(kind({ opening: true, done: true })).toBe("opening");
    expect(kind({ done: true, draft: true })).toBe("done");
    expect(kind({ draft: true, remoteDraft: true })).toBe("draft");
    expect(kind({ remoteDraft: true })).toBe("remote-draft");
    expect(kind({})).toBe("idle");
  });

  it("shows a delegated-wait parent that is not busy as waiting, not idle or done", () => {
    expect(kind({ wait: { kind: "delegated", count: 1 }, done: true })).toBe("waiting");
  });

  it("shows the turn's own subagents, commands and background work as working", () => {
    for (const own of ["agents", "commands", "tasks"] as const)
      expect(kind({ busy: true, wait: { kind: own, count: 4 } })).toBe("working");
    expect(kind({ wait: { kind: "pull-request", count: 1 } })).toBe("waiting");
  });

  it("never shows Stopped while the session is busy, waiting, needs approval, or opening", () => {
    expect(kind({ issue: "stopped" })).toBe("stopped");
    expect(kind({ issue: "stopped", busy: true })).toBe("working");
    expect(kind({ issue: "stopped", busy: true, wait: { kind: "commands", count: 2 } })).toBe(
      "working",
    );
    expect(kind({ issue: "stopped", wait })).toBe("waiting");
    expect(kind({ issue: "stopped", needsApproval: true })).toBe("input");
    expect(kind({ issue: "stopped", opening: true })).toBe("opening");
  });
});
