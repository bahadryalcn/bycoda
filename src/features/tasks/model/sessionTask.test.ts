// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORK_REQUEST_USED } from "../../../shared/model/host-contracts/work-draft";
import { createSessionTask, sessionTaskDraft, taskTitleFromRequest } from "./sessionTask";
import { forgetDeletedSessionTasks, RECEIPT_LIFETIME_MS } from "./sessionTaskReceipts";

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
const TARGET = JSON.stringify(["local", "env", "shop"]);
type BeforeSend = (target: string, environmentId: string) => void;
/** Sends like `composeWork`: the target is saved first, then the reply arrives or is lost. */
const sends =
  (reply: Error | { id: string }) => async (_: unknown, __: unknown, save?: BeforeSend) => {
    save?.(TARGET, "env");
    if (reply instanceof Error) throw reply;
    return { kind: "task", ...reply };
  };
const creation = (call: number) => composeWork.mock.calls[call][1].creation;
const lost = new Error("lost reply");
const created = (title: string) => ({
  kind: "created",
  title,
  machineId: "local",
  taskId: "work-a",
});

beforeEach(() => {
  window.localStorage.clear();
  composeWork.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
    composeWork.mockImplementation(sends({ id: "work-a" }));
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
    expect(first).toEqual(created("Do it"));
    expect(second).toBe(first);
  });

  it("creates a new task for the same words once the first result is known", async () => {
    composeWork.mockImplementation(sends({ id: "work-a" }));
    await createSessionTask(session, "Again");
    expect(window.localStorage.length).toBe(0);
    expect(await createSessionTask(session, "Again")).toEqual(created("Again"));
    expect(creation(1).id).not.toBe(creation(0).id);
    expect(creation(1).attempted).toBeUndefined();
  });

  it("recovers a lost send on its saved target after a restart, with today's settings", async () => {
    composeWork.mockImplementationOnce(sends(lost));
    await expect(createSessionTask(session, "Restart")).rejects.toThrow("lost reply");
    const { id } = creation(0);
    const key = window.localStorage.key(0)!;
    expect(key + window.localStorage.getItem(key)).not.toContain("Restart");

    vi.resetModules();
    const restarted = await import("./sessionTask");
    composeWork.mockResolvedValueOnce({ kind: "task", id: "work-a", recovered: true });
    expect(
      await restarted.createSessionTask({ ...session, model: "claude:other" }, "Restart"),
    ).toEqual({ ...created("Restart"), kind: "existing" });
    // `composeWork` looks for an attempted id first, and refuses any other target.
    expect(composeWork.mock.calls[1][1]).toMatchObject({
      model: "claude:other",
      creation: { id, target: TARGET, attempted: true, via: "task" },
    });

    // The owner was told, so the same words make a new task.
    composeWork.mockImplementationOnce(sends({ id: "work-a" }));
    await restarted.createSessionTask(session, "Restart");
    expect(creation(2).id).not.toBe(id);
  });

  it("keeps the id while a moved project is refused", async () => {
    composeWork.mockImplementationOnce(sends(lost)).mockRejectedValue(new Error("moved"));
    await expect(createSessionTask(session, "Move")).rejects.toThrow("lost reply");
    await expect(createSessionTask(session, "Move")).rejects.toThrow("moved");
    await expect(createSessionTask(session, "Move")).rejects.toThrow("moved");
    expect(creation(2)).toMatchObject({ id: creation(0).id, target: TARGET });
  });

  it("asks after 24 hours, counted from the first send, and creates only on request", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 2_000_000_000_000 });
    composeWork.mockImplementation(sends(lost));
    await expect(createSessionTask(session, "Old")).rejects.toThrow("lost reply");
    vi.setSystemTime(Date.now() + RECEIPT_LIFETIME_MS - 1);
    await expect(createSessionTask(session, "Old")).rejects.toThrow("lost reply");
    expect(creation(1).id).toBe(creation(0).id);

    vi.setSystemTime(Date.now() + 1);
    for (let attempt = 0; attempt < 2; attempt++)
      expect(await createSessionTask(session, "Old")).toEqual({ kind: "ask", reason: "unknown" });
    expect(composeWork).toHaveBeenCalledTimes(2);

    composeWork.mockImplementation(sends({ id: "work-a" }));
    expect(await createSessionTask(session, "Old", { createNew: true })).toEqual(created("Old"));
    expect(creation(2).id).not.toBe(creation(0).id);
    expect(window.localStorage.length).toBe(0);
  });

  it.each([
    ["gone", "deleted"],
    ["different", "unknown"],
  ] as const)("asks when the Host says the id was used: %s", async (refusal, reason) => {
    composeWork
      .mockImplementationOnce(sends(lost))
      .mockRejectedValue(new Error(`Host rejected request: ${WORK_REQUEST_USED[refusal]}`));
    await expect(createSessionTask(session, "Gone")).rejects.toThrow("lost reply");
    expect(await createSessionTask(session, "Gone")).toEqual({ kind: "ask", reason });
    expect(await createSessionTask(session, "Gone")).toEqual({ kind: "ask", reason });
    expect(creation(2).id).toBe(creation(0).id);
  });

  it("keeps the owner's new id when its reply is lost too", async () => {
    composeWork.mockImplementation(sends(lost));
    await expect(createSessionTask(session, "Twice")).rejects.toThrow("lost reply");
    await expect(createSessionTask(session, "Twice", { createNew: true })).rejects.toThrow();
    await expect(createSessionTask(session, "Twice")).rejects.toThrow();
    expect(creation(1).id).not.toBe(creation(0).id);
    expect(creation(2).id).toBe(creation(1).id);
  });

  it("finds an attempt from before the chat got its Host id", async () => {
    composeWork.mockImplementation(sends(lost));
    await expect(createSessionTask({ ...session, id: "draft" }, "First")).rejects.toThrow();
    await expect(createSessionTask(session, "First", { earlierId: "draft" })).rejects.toThrow();
    expect(creation(1).id).toBe(creation(0).id);
  });

  it("sends nothing when the receipt cannot be saved, and the next try starts fresh", async () => {
    const send = vi.fn();
    composeWork.mockImplementation(async (_: unknown, __: unknown, save?: BeforeSend) => {
      save?.(TARGET, "env");
      send();
      return { kind: "task", id: "work-a" };
    });
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage is full");
    });
    await expect(createSessionTask(session, "No room")).rejects.toThrow("storage is full");
    expect(send).not.toHaveBeenCalled();
    full.mockRestore();
    expect(await createSessionTask(session, "No room")).toEqual(created("No room"));
  });

  it("leaves no record when the chat is deleted during the send", async () => {
    composeWork.mockImplementation(async (_: unknown, __: unknown, save?: BeforeSend) => {
      forgetDeletedSessionTasks("env", "sessions.delete", { sessionId: session.id });
      save?.(TARGET, "env");
      throw lost;
    });
    await expect(createSessionTask(session, "Deleted chat")).rejects.toThrow("lost reply");
    expect(window.localStorage.length).toBe(0);
  });
});
