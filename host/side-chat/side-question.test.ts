import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../src/features/sessions/model/session";
import { SideQuestionParamsSchema } from "../../src/shared/model/host-contracts/side-chat";
import { SessionChangeVersions } from "../storage/session-change-versions";
import { SideRunGuard } from "./run-guard";
import { PhoneSideQuestions } from "./side-question";

type RunInput = { cwd: string; prompt: string; signal: AbortSignal };

const deferred = () => {
  let resolve!: (answer: string) => void;
  const promise = new Promise<string>((done) => (resolve = done));
  return { promise, resolve };
};
const flush = () => new Promise((done) => setTimeout(done, 0));
const allow = async () => {};
const phone = { id: "phone", authorize: allow };
const params = (sessionId = "a", question = "Why?", history: unknown[] = []) =>
  SideQuestionParamsSchema.parse({ sessionId, question, history });

/** Each chat has its own folder, so a test can tell the runs apart. */
function setup(
  run: (input: RunInput) => Promise<string>,
  options: { deadlineMs?: number; keepMs?: number; session?: Partial<Session> } = {},
) {
  const deleted = new Set<string>();
  const changed = new Set<() => void>();
  const overrides: Partial<Session> = { ...options.session };
  const versions = new SessionChangeVersions();
  const store = {
    versions,
    session: vi.fn(async (id: string) => {
      if (deleted.has(id)) throw new Error("Session not found on this machine");
      return {
        session: {
          harness: "claude",
          model: "sonnet",
          cwd: `/work/${id}`,
          blocks: [
            { id: "u1", role: "user", text: "Fix the bug", durationMs: 10 },
            { id: "a1", role: "assistant", text: "Fixed it" },
          ],
          ...overrides,
        } as Session,
      };
    }),
    subscribeChanges: (listener: () => void) => {
      changed.add(listener);
      return () => void changed.delete(listener);
    },
    db: { outsideScope: <T>(work: () => T) => work() },
  };
  const guard = new SideRunGuard(store);
  const provider = vi.fn(run);
  const questions = new PhoneSideQuestions(store, guard, {
    run: provider as never,
    deadlineMs: options.deadlineMs,
    keepMs: options.keepMs,
  });
  const remove = (id: string) => {
    deleted.add(id);
    versions.retire(id);
  };
  const removeWorktree = () => {
    overrides.worktreeRemoved = true;
    for (const listener of changed) listener();
  };
  return { store, guard, provider, questions, overrides, remove, removeWorktree };
}

/** A provider that answers only when it is stopped. */
const untilStopped = ({ signal }: RunInput) =>
  new Promise<string>((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("cancelled")));
  });

describe("phone side questions", () => {
  it("runs an ephemeral plan-intent prompt that carries snapshot and side thread", async () => {
    const t = setup(async () => "  Because.  ");
    const authorize = vi.fn(allow);
    const history = [
      { role: "user", text: "Earlier?" },
      { role: "assistant", text: "Yes" },
    ];
    await expect(
      t.questions.ask(params("a", "Why?", history), { id: "phone", authorize }),
    ).resolves.toEqual({ answer: "Because." });
    const [call] = t.provider.mock.calls[0]!;
    expect(call).toMatchObject({ ephemeral: true, intent: "plan", cwd: "/work/a" });
    expect(call.prompt).toContain("Fix the bug");
    expect(call.prompt).toContain("User: Earlier?");
    expect(call.prompt).toContain("User: Why?");
    expect(authorize).toHaveBeenCalledOnce();
  });

  it("refuses unsupported agents, missing cwd and empty sessions without starting a run", async () => {
    const refuses = async (session: Record<string, unknown>, reason: RegExp) => {
      const t = setup(async () => "Ok.", { session: session as Partial<Session> });
      await expect(t.questions.ask(params(), phone)).rejects.toThrow(reason);
      expect(t.provider).not.toHaveBeenCalled();
    };
    for (const harness of ["cursor", "grok", "fx"]) await refuses({ harness }, /not available/);
    await refuses({ cwd: "~" }, /working directory/);
    await refuses({ blocks: [] }, /no messages/);
  });

  it("does not keep a failure, and frees the chat and its place", async () => {
    const answers = ["  ", "Ok."];
    const t = setup(async () => answers.shift()!);
    const denied = async () => {
      throw new Error("revoked");
    };
    await expect(t.questions.ask(params(), { id: "phone", authorize: denied })).rejects.toThrow(
      "revoked",
    );
    expect(t.provider).not.toHaveBeenCalled();
    await expect(t.questions.ask(params(), phone)).rejects.toThrow(/no answer/);
    await expect(t.questions.ask(params(), phone)).resolves.toEqual({ answer: "Ok." });
  });
});

describe("a resend after a lost reply", () => {
  it("joins the running answer, and refuses every other question for that chat", async () => {
    const gate = deferred();
    const t = setup(() => gate.promise);
    const first = t.questions.ask(params(), phone);
    const again = t.questions.ask(params(), phone);
    await flush();
    await expect(t.questions.ask(params("a", "How?"), phone)).rejects.toThrow(/already running/);
    await expect(t.questions.ask(params(), { ...phone, id: "tablet" })).rejects.toThrow(
      /already running/,
    );
    gate.resolve("Done.");
    await expect(Promise.all([first, again])).resolves.toEqual([
      { answer: "Done." },
      { answer: "Done." },
    ]);
    expect(t.provider).toHaveBeenCalledOnce();
  });

  it("gets a finished answer again, but a new question with the same words runs", async () => {
    let count = 0;
    const t = setup(async () => `Answer ${++count}`);
    await t.questions.ask(params(), phone);
    await expect(t.questions.ask(params(), phone)).resolves.toEqual({ answer: "Answer 1" });

    // A phone that got the answer sends it as an earlier message.
    const history = [
      { role: "user", text: "Why?" },
      { role: "assistant", text: "Answer 1" },
    ];
    await expect(t.questions.ask(params("a", "Why?", history), phone)).resolves.toEqual({
      answer: "Answer 2",
    });
    await expect(t.questions.ask(params(), { ...phone, id: "tablet" })).resolves.toEqual({
      answer: "Answer 3",
    });
    t.remove("a");
    await expect(t.questions.ask(params(), phone)).rejects.toThrow(/not found/);
  });

  const blocks = (...more: unknown[]) =>
    [
      { id: "u1", role: "user", text: "Fix the bug", durationMs: 10 },
      { id: "a1", role: "assistant", text: "Fixed it" },
      ...more,
    ] as Session["blocks"];

  it.each<[string, Partial<Session>]>([
    ["a finished turn", { blocks: blocks({ id: "u2", role: "user", text: "Go", durationMs: 5 }) }],
    ["a rewind", { blocks: blocks().map((block) => ({ ...block, id: `${block.id}-0` })) }],
    ["another model", { model: "opus" }],
    ["other settings", { modelSettings: { effort: "high" } }],
    ["another folder", { cwd: "/work/elsewhere" }],
    ["another provider", { harness: "opencode", model: "opencode:shop/large" }],
  ])("runs again after %s", async (_, change) => {
    let count = 0;
    const t = setup(async () => `Answer ${++count}`);
    await t.questions.ask(params(), phone);
    Object.assign(t.overrides, change);
    await expect(t.questions.ask(params(), phone)).resolves.toEqual({ answer: "Answer 2" });
    await expect(t.questions.ask(params(), phone)).resolves.toEqual({ answer: "Answer 2" });
  });

  it("runs again with another account", async () => {
    let count = 0;
    // OpenCode has no account profiles to look up.
    const session: Partial<Session> = { harness: "opencode", providerAccountId: "first" };
    const t = setup(async () => `Answer ${++count}`, { session });
    await t.questions.ask(params(), phone);
    t.overrides.providerAccountId = "second";
    await expect(t.questions.ask(params(), phone)).resolves.toEqual({ answer: "Answer 2" });
  });

  it("keeps the answer while a turn runs, and runs a changed chat's resend only once", async () => {
    const t = setup(async () => "Ok.");
    await t.questions.ask(params(), phone);
    t.overrides.blocks = blocks(
      { id: "u2", role: "user", text: "Go on" },
      { id: "a2", role: "assistant", text: "Working" },
    );
    await t.questions.ask(params(), phone);
    expect(t.provider).toHaveBeenCalledOnce();

    t.overrides.model = "opus";
    await Promise.all([t.questions.ask(params(), phone), t.questions.ask(params(), phone)]);
    expect(t.provider).toHaveBeenCalledTimes(2);
  });

  it("gives no kept answer after the worktree was removed", async () => {
    const t = setup(async () => "Ok.");
    await t.questions.ask(params(), phone);
    t.removeWorktree();
    await expect(t.questions.ask(params(), phone)).rejects.toMatchObject({
      code: "workingDirectoryRequired",
    });
    expect(t.provider).toHaveBeenCalledOnce();
  });

  it("runs the same request again once the answer is no longer kept", async () => {
    const t = setup(async () => "Ok.", { keepMs: 10 });
    await t.questions.ask(params(), phone);
    await new Promise((done) => setTimeout(done, 40));
    await t.questions.ask(params(), phone);
    expect(t.provider).toHaveBeenCalledTimes(2);
  });
});

describe("places and time limits", () => {
  it("runs at most the Host limit at once and starts queued questions as places free", async () => {
    const gates = new Map(["/work/a", "/work/b", "/work/c"].map((cwd) => [cwd, deferred()]));
    const t = setup(({ cwd }) => gates.get(cwd)!.promise);
    const questions = ["a", "b", "c"].map((id) => t.questions.ask(params(id), phone));
    await flush();
    expect(t.provider).toHaveBeenCalledTimes(2);
    gates.get("/work/a")!.resolve("A");
    await expect(questions[0]).resolves.toEqual({ answer: "A" });
    await flush();
    expect(t.provider).toHaveBeenCalledTimes(3);
    gates.get("/work/b")!.resolve("B");
    gates.get("/work/c")!.resolve("C");
    await expect(Promise.all(questions.slice(1))).resolves.toEqual([
      { answer: "B" },
      { answer: "C" },
    ]);
  });

  it("refuses overflow before reading the chat and admits it after a queued one ends", async () => {
    const gate = deferred();
    const t = setup(() => gate.promise);
    const questions = ["a", "b", "c", "d"].map((id) => t.questions.ask(params(id), phone));
    const settled = Promise.allSettled(questions);
    await flush();
    try {
      await expect(t.questions.ask(params("e"), phone)).rejects.toThrow(/queue is full/i);
      expect(t.store.session.mock.calls.some(([id]) => id === "e")).toBe(false);
      t.remove("c");
      await expect(questions[2]).rejects.toThrow(/deleted/);
      const admitted = t.questions.ask(params("e"), phone);
      gate.resolve("Done.");
      await expect(admitted).resolves.toEqual({ answer: "Done." });
    } finally {
      gate.resolve("Done.");
      await settled;
    }
  });

  it("never starts a question that expires while it waits, and then accepts a new one", async () => {
    const gate = deferred();
    const busy = setup(() => gate.promise);
    const running = ["a", "b"].map((id) => busy.questions.ask(params(id), phone));
    await flush();
    // Places are shared by the whole Host process.
    const waiting = setup(async () => "Ok.", { deadlineMs: 20 });
    await expect(waiting.questions.ask(params("c"), phone)).rejects.toMatchObject({
      code: "timedOut",
    });
    expect(waiting.store.session).not.toHaveBeenCalled();
    gate.resolve("Done.");
    await Promise.all(running);
    expect(waiting.provider).not.toHaveBeenCalled();
    await expect(waiting.questions.ask(params("c"), phone)).resolves.toEqual({ answer: "Ok." });
  });

  it("starts nothing when the time is up while it prepares the answer", async () => {
    const t = setup(async () => "Ok.", { deadlineMs: 20 });
    const authorize = () => new Promise<void>((resolve) => setTimeout(resolve, 60));
    await expect(t.questions.ask(params(), { id: "phone", authorize })).rejects.toMatchObject({
      code: "timedOut",
    });
    expect(t.provider).not.toHaveBeenCalled();
  });

  it("stops a running answer when the time is up", async () => {
    const t = setup(untilStopped, { deadlineMs: 20 });
    await expect(t.questions.ask(params(), phone)).rejects.toMatchObject({ code: "timedOut" });
    expect(t.provider.mock.calls[0]![0].signal.aborted).toBe(true);
  });
});

describe("shutdown and deletion", () => {
  it("stops running questions, starts no waiting one and refuses new ones at shutdown", async () => {
    const t = setup(untilStopped);
    const questions = ["a", "b", "c"].map((id) => t.questions.ask(params(id), phone));
    const settled = Promise.allSettled(questions);
    await flush();
    expect(t.provider).toHaveBeenCalledTimes(2);
    t.guard.close();
    for (const [{ signal }] of t.provider.mock.calls) expect(signal.aborted).toBe(true);
    for (const result of await settled)
      expect(result).toMatchObject({
        status: "rejected",
        reason: { message: expect.stringContaining("stopped before") },
      });
    await expect(t.questions.ask(params("d"), phone)).rejects.toThrow(/stopping/);
    expect(t.provider).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the chat is deleted", "deleted", "deleted"],
    ["the Host shuts down", "closed", "stopped before"],
    ["its worktree is removed", "worktree", "working directory"],
  ] as const)("starts nothing when %s during the last access check", async (_, end, message) => {
    const t = setup(async () => "Ok.");
    const gate = deferred();
    const authorize = vi.fn(async () => void (await gate.promise));
    const question = t.questions.ask(params(), { id: "phone", authorize });
    const failed = expect(question).rejects.toThrow(message);
    await vi.waitFor(() => expect(authorize).toHaveBeenCalled());
    if (end === "deleted") t.remove("a");
    else if (end === "closed") t.guard.close();
    else t.removeWorktree();
    gate.resolve("");
    await failed;
    expect(t.provider).not.toHaveBeenCalled();
  });

  it("stops the run at once when its chat is deleted, and leaves other chats alone", async () => {
    const t = setup(untilStopped);
    const questions = ["a", "b"].map((id) => t.questions.ask(params(id), phone));
    const settled = Promise.allSettled(questions);
    await flush();
    t.remove("a");
    expect(t.provider.mock.calls.map(([{ signal }]) => signal.aborted)).toEqual([true, false]);
    await expect(questions[0]).rejects.toThrow(/deleted/);
    t.guard.close();
    await settled;
  });

  it("stops the run when its worktree is removed and the chat stays", async () => {
    const t = setup(untilStopped);
    const question = t.questions.ask(params(), phone);
    const failed = expect(question).rejects.toMatchObject({ code: "workingDirectoryRequired" });
    await flush();
    t.removeWorktree();
    await failed;
    expect(t.provider.mock.calls[0]![0].signal.aborted).toBe(true);
  });
});
