// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionTask, sessionTaskDraft, taskTitleFromRequest } from "./sessionTask";

const composeWork = vi.hoisted(() => vi.fn());
vi.mock("./taskClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./taskClient")>()),
  taskMachines: async () => [{ id: "local" }],
}));
vi.mock("./workComposeClient", () => ({ composeWork }));

const session = {
  id: "session-a",
  cwd: "/repo",
  harness: "claude" as const,
  model: "claude:test",
  modelSettings: { effort: "high" },
  runtimeMode: "auto" as const,
};

beforeEach(() => {
  window.localStorage.clear();
  composeWork.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe("sessionTaskDraft", () => {
  it("keeps the request exactly as typed and titles the task from its first line", () => {
    const request = "Fix the login button label.\nIt says Sing in.";
    const draft = sessionTaskDraft(session, request);
    expect(draft.request).toBe(request);
    expect(draft.prompt).toBe(request);
    expect(draft.title).toBe("Fix the login button label.");
    expect(draft.origin).toEqual({ kind: "session", sessionId: "session-a" });
    expect(draft).toMatchObject({ review: true, autoMerge: false, continueUntilDone: false });
  });

  it("shortens a long first line to a title", () => {
    expect(taskTitleFromRequest("x".repeat(300)).length).toBeLessThanOrEqual(80);
    expect(taskTitleFromRequest("\n\n  Second line wins\nthird")).toBe("Second line wins");
  });
});

describe("createSessionTask", () => {
  it("sends one work draft, saved for later, for the same request delivered twice at once", async () => {
    composeWork.mockResolvedValue({ kind: "task", id: "work-a" });
    const [first, second] = await Promise.all([
      createSessionTask(session, "Do it"),
      createSessionTask(session, "Do it"),
    ]);
    expect(composeWork).toHaveBeenCalledTimes(1);
    expect(composeWork.mock.calls[0][1]).toMatchObject({
      request: "Do it",
      prompt: "Do it",
      shape: "task",
      when: "later",
      origin: { kind: "session", sessionId: "session-a" },
    });
    expect(first).toEqual({ kind: "task", id: "work-a", title: "Do it" });
    expect(second).toBe(first);
  });

  it("retries with the same creation receipt after a failure", async () => {
    composeWork
      .mockRejectedValueOnce(new Error("lost reply"))
      .mockResolvedValue({ kind: "task", id: "t" });
    await expect(createSessionTask(session, "Retry me")).rejects.toThrow("lost reply");
    await createSessionTask(session, "Retry me");
    expect(composeWork.mock.calls[1][1]).toBe(composeWork.mock.calls[0][1]);
  });

  it("looks for the same task after a lost reply and a restart", async () => {
    composeWork
      .mockRejectedValueOnce(new Error("lost reply"))
      .mockResolvedValue({ kind: "task", id: "t" });
    await expect(createSessionTask(session, "Restart")).rejects.toThrow("lost reply");
    const { id } = composeWork.mock.calls[0][1].creation;

    vi.resetModules();
    const restarted = await import("./sessionTask");
    await restarted.createSessionTask(session, "Restart");
    expect(composeWork.mock.calls[1][1]).toMatchObject({
      request: "Restart",
      creation: { id, attempted: true, via: "task" },
    });

    // Its result is known now, so the same words make a new task.
    await restarted.createSessionTask(session, "Restart");
    expect(composeWork.mock.calls[2][1].creation.id).not.toBe(id);
  });

  it("sends nothing when the receipt cannot be saved", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage is full");
    });
    await expect(createSessionTask(session, "No room")).rejects.toThrow("storage is full");
    expect(composeWork).not.toHaveBeenCalled();
  });
});
