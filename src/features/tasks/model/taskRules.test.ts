import { describe, expect, it } from "vitest";
import { canReturnToTodo } from "./taskRules";

describe("canReturnToTodo", () => {
  it("allows an unstarted queued task without an unmerged branch to return to To do", () => {
    expect(canReturnToTodo({ status: "queued" })).toBe(true);
    expect(canReturnToTodo({ status: "queued", branch: "bycoda/t/1", merged: true })).toBe(true);
    expect(canReturnToTodo({ status: "done", startedAt: 100, sessionId: "s1" })).toBe(true);
    expect(canReturnToTodo({ status: "blocked", startedAt: 100, branch: "bycoda/t/1" })).toBe(true);
  });

  it("blocks queued tasks that already started, have a session, or hold an unmerged branch", () => {
    expect(canReturnToTodo({ status: "queued", startedAt: 100 })).toBe(false);
    expect(canReturnToTodo({ status: "queued", sessionId: "sess-1" })).toBe(false);
    expect(canReturnToTodo({ status: "queued", branch: "bycoda/t/1", merged: false })).toBe(false);
  });
});
