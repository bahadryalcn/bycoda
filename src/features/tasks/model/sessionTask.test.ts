// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORK_REQUEST_USED } from "../../../shared/model/host-contracts/work-draft";
import {
  createSessionTask,
  sessionTaskDraft,
  type SessionTaskResult,
  taskTitleFromRequest,
} from "./sessionTask";
import { ATTEMPT_LIMIT_MS } from "./sessionTaskLock";
import {
  copySessionTaskRecords,
  forgetDeletedSessionTasks,
  keepRecordsOnDiscard,
  RECEIPT_LIFETIME_MS,
} from "./sessionTaskReceipts";
import { WorkTargetChangedError } from "./workComposeClient";

const composeWork = vi.hoisted(() => vi.fn());
vi.mock("./taskClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./taskClient")>()),
  taskMachines: async () => [{ id: "local" }],
}));
// One class for all copies of the module, so a restarted copy recognizes it too.
const TargetChanged = vi.hoisted(() => class extends Error {});
vi.mock("./workComposeClient", () => ({ composeWork, WorkTargetChangedError: TargetChanged }));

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
/** The unfinished attempts. Finished ones leave a marker with no message text. */
const records = () =>
  Object.keys(window.localStorage).filter((key) => key.includes(".creation.")).length;
const answerOf = (result: SessionTaskResult) => {
  if (!("answer" in result)) throw new Error("This result asks nothing.");
  return result.answer;
};
/** A second window: its own copy of the module, with the same storage and locks. */
const otherWindow = async () => {
  vi.resetModules();
  return (await import("./sessionTask")).createSessionTask;
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
let lockRequests = 0;
const lost = new Error("lost reply");
const created = (title: string) => ({
  kind: "created",
  title,
  machineId: "local",
  taskId: "work-a",
});

beforeEach(() => {
  lockRequests = 0;
  const tails = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (name: string, _: unknown, run: () => Promise<unknown>) => {
        lockRequests += 1;
        const result = (tails.get(name) ?? Promise.resolve()).then(run);
        tails.set(
          name,
          result.catch(() => undefined),
        );
        return result;
      },
    },
  });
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
    expect(records()).toBe(0);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("Again");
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
    ).toMatchObject({ ...created("Restart"), kind: "existing" });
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

  it("asks after a move, keeps the id until the answer, and then uses the new place", async () => {
    composeWork
      .mockImplementationOnce(sends(lost))
      .mockRejectedValueOnce(new WorkTargetChangedError("moved"))
      .mockRejectedValueOnce(new WorkTargetChangedError("moved"))
      .mockImplementation(sends({ id: "work-b" }));
    await expect(createSessionTask(session, "Move")).rejects.toThrow("lost reply");
    await createSessionTask(session, "Move");
    const asked = await createSessionTask(session, "Move");
    expect(asked).toMatchObject({ kind: "ask", reason: "unknown" });
    expect(creation(2)).toMatchObject({ id: creation(0).id, target: TARGET });

    const moved = { ...session, cwd: "/blog" };
    await createSessionTask(moved, "Move", { createNew: answerOf(asked) });
    expect(composeWork.mock.calls[3][1].cwd).toBe("/blog");
    expect(creation(3).target).toBeUndefined();
    expect(creation(3).id).not.toBe(creation(0).id);
    expect(records()).toBe(0);
  });

  it("asks after 24 hours, counted from the first send, and creates only on request", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 2_000_000_000_000 });
    composeWork.mockImplementation(sends(lost));
    await expect(createSessionTask(session, "Old")).rejects.toThrow("lost reply");
    vi.setSystemTime(Date.now() + RECEIPT_LIFETIME_MS - 1);
    await expect(createSessionTask(session, "Old")).rejects.toThrow("lost reply");
    expect(creation(1).id).toBe(creation(0).id);

    vi.setSystemTime(Date.now() + 1);
    await createSessionTask(session, "Old");
    const asked = await createSessionTask(session, "Old");
    expect(asked).toMatchObject({ kind: "ask", reason: "unknown" });
    expect(composeWork).toHaveBeenCalledTimes(2);

    composeWork.mockImplementation(sends({ id: "work-a" }));
    const createNew = answerOf(asked);
    expect(await createSessionTask(session, "Old", { createNew })).toEqual(created("Old"));
    expect(creation(2).id).not.toBe(creation(0).id);
    expect(records()).toBe(0);
  });

  it.each([
    ["gone", "deleted"],
    ["different", "unknown"],
  ] as const)("asks when the Host says the id was used: %s", async (refusal, reason) => {
    composeWork
      .mockImplementationOnce(sends(lost))
      .mockRejectedValue(new Error(`Host rejected request: ${WORK_REQUEST_USED[refusal]}`));
    await expect(createSessionTask(session, "Gone")).rejects.toThrow("lost reply");
    expect(await createSessionTask(session, "Gone")).toMatchObject({ kind: "ask", reason });
    expect(await createSessionTask(session, "Gone")).toMatchObject({ kind: "ask", reason });
    expect(creation(2).id).toBe(creation(0).id);
  });

  /** A send whose reply is lost, and then the question about it. */
  const askAbout = async (request: string) => {
    composeWork
      .mockImplementationOnce(sends(lost))
      .mockRejectedValueOnce(new Error(WORK_REQUEST_USED.gone));
    await expect(createSessionTask(session, request)).rejects.toThrow("lost reply");
    return answerOf(await createSessionTask(session, request));
  };

  it("keeps the owner's new id when its reply is lost too, also for the old answer", async () => {
    const createNew = await askAbout("Twice");
    composeWork.mockImplementation(sends(lost));
    await expect(createSessionTask(session, "Twice", { createNew })).rejects.toThrow();
    await expect(createSessionTask(session, "Twice")).rejects.toThrow();
    // Another window still shows the first question.
    await expect((await otherWindow())(session, "Twice", { createNew })).rejects.toThrow();
    expect(creation(2).id).not.toBe(creation(0).id);
    expect(creation(3).id).toBe(creation(2).id);
    expect(creation(4).id).toBe(creation(2).id);
  });

  it("makes one task when two windows send the same request", async () => {
    const project = deferred<void>();
    composeWork.mockImplementation(async (_: unknown, __: unknown, save?: BeforeSend) => {
      await project.promise;
      save?.(TARGET, "env");
      return { kind: "task", id: "work-a" };
    });
    const first = createSessionTask(session, "Both");
    const second = (await otherWindow())(session, "Both");
    await vi.waitFor(() => expect(lockRequests).toBe(2));
    project.resolve();
    expect(await first).toEqual(created("Both"));
    expect(await second).toMatchObject({ ...created("Both"), kind: "existing" });
    expect(composeWork).toHaveBeenCalledOnce();
  });

  it("makes one new task when two windows answer the same question", async () => {
    const createNew = await askAbout("Answer");
    composeWork.mockImplementation(sends({ id: "work-new" }));
    const results = await Promise.all([
      createSessionTask(session, "Answer", { createNew }),
      (await otherWindow())(session, "Answer", { createNew }),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(["created", "existing"]);
    expect(results).toContainEqual(expect.objectContaining({ taskId: "work-new" }));
    expect(composeWork).toHaveBeenCalledTimes(3);
  });

  it("sends nothing when there are no locks", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    await expect(createSessionTask(session, "No locks")).rejects.toThrow("Nothing was sent.");
    expect(composeWork).not.toHaveBeenCalled();
  });

  it("never sends from an attempt that ran out of time before its send", async () => {
    vi.useFakeTimers();
    const project = deferred<void>();
    const sent = vi.fn();
    composeWork.mockImplementationOnce(async (_: unknown, __: unknown, save?: BeforeSend) => {
      await project.promise;
      save?.(TARGET, "env");
      sent();
      return { kind: "task", id: "work-late" };
    });
    const hung = expect(createSessionTask(session, "Hung")).rejects.toThrow("This took too long.");
    await vi.waitFor(() => expect(composeWork).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(ATTEMPT_LIMIT_MS);
    await hung;
    expect(records()).toBe(0);

    composeWork.mockImplementation(sends(lost));
    await expect(createSessionTask(session, "Hung")).rejects.toThrow("lost reply");
    project.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).not.toHaveBeenCalled();
    expect(records()).toBe(1);
  });

  it("uses the saved id again after a hung send, and its late success changes nothing", async () => {
    vi.useFakeTimers();
    const reply = deferred<{ kind: "task"; id: string }>();
    composeWork.mockImplementationOnce(async (_: unknown, __: unknown, save?: BeforeSend) => {
      save?.(TARGET, "env");
      return reply.promise;
    });
    const clearUnsent = vi.fn();
    const hung = expect(createSessionTask(session, "Late", { clearUnsent })).rejects.toThrow(
      "This took too long.",
    );
    await vi.waitFor(() => expect(records()).toBe(1));
    await vi.advanceTimersByTimeAsync(ATTEMPT_LIMIT_MS);
    await hung;

    composeWork.mockImplementation(sends(lost));
    await expect(createSessionTask(session, "Late")).rejects.toThrow("lost reply");
    expect(creation(1).id).toBe(creation(0).id);
    reply.resolve({ kind: "task", id: "work-a" });
    await vi.advanceTimersByTimeAsync(0);
    expect(clearUnsent).not.toHaveBeenCalled();
    expect(records()).toBe(1);
  });

  it("keeps the record until the unsent message is removed, also when that fails", async () => {
    composeWork.mockImplementation(sends({ id: "work-a" }));
    const removal = deferred<void>();
    const clearUnsent = vi.fn(() => {
      expect(records()).toBe(1);
      return removal.promise;
    });
    const first = createSessionTask(session, "Kept", { clearUnsent });
    await vi.waitFor(() => expect(clearUnsent).toHaveBeenCalledOnce());
    removal.reject(new Error("The Host is unavailable."));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await first).toEqual(created("Kept"));
    expect(records()).toBe(1);

    composeWork.mockResolvedValue({ kind: "task", id: "work-a", recovered: true });
    expect(await createSessionTask(session, "Kept")).toMatchObject({ kind: "existing" });
    expect(creation(1).id).toBe(creation(0).id);
    expect(records()).toBe(0);
  });

  it("creates nothing when the unsent message is already gone", async () => {
    const stillUnsent = async () => false;
    expect(await createSessionTask(session, "Deleted", { stillUnsent })).toEqual({ kind: "gone" });
    expect(composeWork).not.toHaveBeenCalled();
  });

  it("finds an attempt from a tab in the chat its message moved to", async () => {
    composeWork.mockImplementationOnce(sends(lost));
    await expect(createSessionTask({ ...session, id: "tab" }, "Moved")).rejects.toThrow("lost");
    copySessionTaskRecords("tab", session.id);
    // Opened in another tab, so the first tab's id is no longer known.
    composeWork.mockResolvedValue({ kind: "task", id: "work-a", recovered: true });
    expect(await createSessionTask(session, "Moved", { earlierId: "other-tab" })).toMatchObject({
      kind: "existing",
    });
    expect(creation(1).id).toBe(creation(0).id);
    expect(records()).toBe(0);
  });

  it("forgets a first send that certainly never left, but not any other failure", async () => {
    const unsent = Object.assign(new Error("RPC_WS_UNAVAILABLE: no connection"), {
      code: "RPC_WS_UNAVAILABLE",
      uncertain: false,
    });
    composeWork.mockImplementationOnce(sends(unsent));
    await expect(createSessionTask(session, "First")).rejects.toThrow("no connection");
    expect(records()).toBe(0);

    // Over HTTP this can also follow a write.
    const refused = new Error("Host rejected request: Machine is unreachable");
    composeWork.mockImplementationOnce(sends(refused)).mockImplementation(sends(unsent));
    await expect(createSessionTask(session, "First")).rejects.toThrow("Host rejected request");
    expect(records()).toBe(1);
    await expect(createSessionTask(session, "First")).rejects.toThrow("no connection");
    expect(creation(2).id).toBe(creation(1).id);
    expect(records()).toBe(1);
  });

  it("brings back the record that an unsent new task had replaced", async () => {
    const createNew = await askAbout("Back");
    composeWork.mockImplementation(
      sends(Object.assign(new Error("Machine is unreachable"), { delivery: "not-sent" })),
    );
    await expect(createSessionTask(session, "Back", { createNew })).rejects.toThrow();
    await expect(createSessionTask(session, "Back")).rejects.toThrow();
    expect(creation(2).id).not.toBe(creation(0).id);
    expect(creation(3).id).toBe(creation(0).id);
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

  /** A send that waits for its project lookup, and then for its reply. */
  const heldSend = () => {
    const project = deferred<void>();
    const reply = deferred<{ kind: "task"; id: string }>();
    composeWork.mockImplementationOnce(async (_: unknown, __: unknown, save?: BeforeSend) => {
      await project.promise;
      save?.(TARGET, "env");
      return reply.promise;
    });
    return { project, reply };
  };
  const remove = (sessionId: string) =>
    forgetDeletedSessionTasks("env", "sessions.delete", { sessionId });

  it.each([
    ["before", "tab"],
    ["after", "tab"],
    // A local chat has its tab's id.
    ["before", session.id],
    ["after", session.id],
  ])("finds a send saved %s its discarded chat was deleted, in tab %s", async (order, tab) => {
    const { project, reply } = heldSend();
    const sent = expect(createSessionTask(session, "Discard", { earlierId: tab })).rejects.toThrow(
      "lost reply",
    );
    await vi.waitFor(() => expect(composeWork).toHaveBeenCalledOnce());
    const recordsKept = keepRecordsOnDiscard(session.id, tab);
    if (order === "after") {
      remove(session.id);
      recordsKept();
    }
    project.resolve();
    await vi.waitFor(() => expect(records()).toBeGreaterThan(0));
    if (order === "before") {
      remove(session.id);
      recordsKept();
    }
    reply.reject(lost);
    await sent;

    composeWork.mockResolvedValueOnce({ kind: "task", id: "work-a", recovered: true });
    const again = await createSessionTask({ ...session, id: tab }, "Discard", { earlierId: tab });
    expect(again).toMatchObject({ kind: "existing", taskId: "work-a" });
    expect(creation(1)).toMatchObject({ id: creation(0).id, attempted: true });
    expect(records()).toBe(0);
  });

  it.each(["before", "after"])(
    "leaves no record of a local chat that the owner deletes %s its /task is saved",
    async (order) => {
      const { project, reply } = heldSend();
      const sent = expect(
        createSessionTask(session, "Deleted", { earlierId: session.id }),
      ).rejects.toThrow("lost reply");
      await vi.waitFor(() => expect(composeWork).toHaveBeenCalledOnce());
      if (order === "before") remove(session.id);
      project.resolve();
      await vi.waitFor(() => expect(records()).toBeGreaterThan(0));
      if (order === "after") remove(session.id);
      reply.reject(lost);
      await sent;
      expect(records()).toBe(0);
    },
  );

  it("finds an earlier send when its chat is discarded during the retry's lookup", async () => {
    composeWork.mockImplementationOnce(sends(lost));
    await expect(createSessionTask(session, "Lookup")).rejects.toThrow("lost reply");
    const { project, reply } = heldSend();
    const retry = expect(
      createSessionTask(session, "Lookup", { earlierId: "tab" }),
    ).rejects.toThrow("lost reply");
    await vi.waitFor(() => expect(composeWork).toHaveBeenCalledTimes(2));
    remove(session.id);
    project.resolve();
    reply.reject(lost);
    await retry;

    composeWork.mockImplementationOnce(sends(lost));
    await expect(createSessionTask({ ...session, id: "tab" }, "Lookup")).rejects.toThrow();
    expect(creation(2).id).toBe(creation(0).id);
  });

  it("restores the chat and the tab after a send that certainly never left", async () => {
    const unsent = Object.assign(new Error("Machine is unreachable"), { delivery: "not-sent" });
    composeWork.mockImplementationOnce(sends(unsent));
    const tab = { earlierId: "tab" };
    await expect(createSessionTask(session, "Both keys", tab)).rejects.toThrow("unreachable");
    expect(records()).toBe(0);

    const createNew = await askAbout("Both keys");
    composeWork.mockImplementationOnce(sends(unsent)).mockImplementation(sends(lost));
    await expect(createSessionTask(session, "Both keys", { ...tab, createNew })).rejects.toThrow(
      "unreachable",
    );
    for (const id of ["tab", session.id])
      await expect(createSessionTask({ ...session, id }, "Both keys")).rejects.toThrow();
    expect(creation(3).id).not.toBe(creation(1).id);
    expect(creation(4).id).toBe(creation(1).id);
    expect(creation(5).id).toBe(creation(1).id);
  });

  it("sends nothing and keeps no part when only one record can be saved", async () => {
    const real = Storage.prototype.setItem;
    let saves = 0;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      saves += 1;
      if (saves > 1) throw new Error("storage is full");
      real.call(this, key, value);
    });
    composeWork.mockImplementation(sends(lost));
    await expect(createSessionTask(session, "Half", { earlierId: "tab" })).rejects.toThrow(
      "storage is full",
    );
    full.mockRestore();
    expect(records()).toBe(0);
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
