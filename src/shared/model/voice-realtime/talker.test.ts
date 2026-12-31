import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { silenceRefusal } from "./talkerCalls";
import { TalkerWork, type TalkerWorkPorts, type WorkResult } from "./talkerWork";
import { WORK_STEP_KINDS, workStep } from "./talkerWorkSteps";
import { voiceRelayInstructions } from "./voiceRelay";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(ports: Partial<TalkerWorkPorts> = {}) {
  const sent: { request: string; settle(result: WorkResult): void; cancelled: AbortSignal }[] = [];
  const ready = vi.fn();
  let task = 0;
  const work = new TalkerWork({
    now: () => Date.now(),
    newTaskId: () => `task-${++task}`,
    send: (request, { cancelled }) =>
      new Promise((settle) => sent.push({ request, settle, cancelled })),
    steer: async () => false,
    stop: async () => false,
    failure: (error) => ({ status: "failed", text: String(error) }),
    ready,
    ...ports,
  });
  return { work, sent, ready };
}
const done = (text: string): WorkResult => ({ status: "completed", text });
/** A request that runs, and a Host that ends it with `result` once it is stopped. */
async function running(result?: WorkResult) {
  const f = setup({
    stop: async () => {
      if (result) f.sent[0]!.settle(result);
      return true;
    },
  });
  void f.work.ask("one");
  f.work.release();
  await vi.advanceTimersByTimeAsync(0);
  return f;
}

describe("the talker", () => {
  it("keeps its instructions short enough to be read on every turn", () => {
    const base = voiceRelayInstructions("English").length;
    expect(base).toBeLessThanOrEqual(2_300);
    expect(voiceRelayInstructions("English")).toContain("stay_silent");
  });

  it("answers a quick request at once and lets a slow one go on", async () => {
    const { work, sent } = setup();
    const quick = work.ask("quick");
    sent[0]!.settle(done("Two."));
    expect(await quick).toMatchObject({ status: "result", result: { text: "Two." } });
    const slow = work.ask("slow");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await slow).toEqual({ status: "working", taskId: "task-2" });
    expect(work.running).toBe(true);
    sent[1]!.settle(done("Later."));
    await vi.advanceTimersByTimeAsync(0);
    const notice = (await work.nextNotice())!;
    expect(notice).toMatchObject({ kind: "result" });
    expect(notice.text).toContain("Later.");
    expect(await work.nextNotice()).toBeUndefined();
  });

  it("gives up telling a result that never makes a sound", async () => {
    const { work, sent } = setup();
    void work.ask("one");
    work.release();
    sent[0]!.settle(done("Result."));
    await vi.advanceTimersByTimeAsync(0);
    let told = 0;
    for (let notice = await work.nextNotice(); notice && told < 10; told++) {
      work.unheard(notice.id);
      notice = await work.nextNotice();
    }
    expect(told).toBe(3);
  });

  it("keeps the work when a stop cannot reach the assistant", async () => {
    const { work, sent } = setup({
      stop: async () => {
        throw new Error("offline");
      },
    });
    void work.ask("one");
    work.release();
    await expect(work.stop()).rejects.toThrow("offline");
    sent[0]!.settle(done("Finished anyway."));
    await vi.advanceTimersByTimeAsync(0);
    expect((await work.nextNotice())?.text).toContain("Finished anyway.");
  });

  it("stays silent after a quiet stop that ended cleanly", async () => {
    const { work } = await running({ status: "stopped", text: "Stopped." });
    expect(await work.stop({ quiet: true })).toMatchObject({ status: "stopped" });
    expect(await work.nextNotice()).toBeUndefined();
  });

  it.each(["completed", "failed", "uncertain", "needs_owner", "incomplete"] as const)(
    "still tells about work that ended as %s when a quiet stop reached it",
    async (status) => {
      const { work } = await running({ status, text: "What happened." });
      await work.stop({ quiet: true });
      expect(await work.nextNotice()).toMatchObject({
        kind: "result",
        result: { status, text: "What happened." },
      });
      expect(await work.nextNotice()).toBeUndefined();
    },
  );

  it("keeps the ending of other stopped work beside the one it reports", async () => {
    const f = setup({
      stop: async () => {
        f.sent[0]!.settle({ status: "failed", text: "First failed." });
        f.sent[1]!.settle({ status: "uncertain", text: "Second is not certain." });
        return true;
      },
    });
    for (const request of ["one", "two"]) {
      void f.work.ask(request);
      f.work.release();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(await f.work.stop()).toMatchObject({ result: { text: "First failed." } });
    expect((await f.work.nextNotice())?.text).toContain("Second is not certain.");
    expect(await f.work.nextNotice()).toBeUndefined();
  });

  it("tells again what a stop reported when the owner could not hear it", async () => {
    const { work } = await running({ status: "uncertain", text: "It may have been sent." });
    const stopped = await work.stop();
    expect(stopped).toMatchObject({ status: "stopped", id: expect.any(String) });
    work.unheard((stopped as { id: string }).id, false);
    expect((await work.nextNotice())?.text).toContain("It may have been sent.");
  });

  it("says that a quiet stop is not confirmed, unless the work ends before that", async () => {
    const f = await running();
    const stopped = f.work.stop({ quiet: true });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await stopped).toEqual({ status: "stopping" });
    const notice = (await f.work.nextNotice())!;
    expect(notice).toMatchObject({ kind: "stop", text: expect.stringContaining("not confirmed") });
    f.work.heard(notice.id);
    f.sent[0]!.settle({ status: "stopped", text: "Stopped." });
    await vi.advanceTimersByTimeAsync(0);
    expect(await f.work.nextNotice()).toMatchObject({ kind: "result" });

    const late = await running();
    const asked = late.work.stop({ quiet: true });
    await vi.advanceTimersByTimeAsync(2_000);
    await asked;
    late.sent[0]!.settle({ status: "stopped", text: "Stopped." });
    await vi.advanceTimersByTimeAsync(0);
    expect(await late.work.nextNotice()).toBeUndefined();
  });

  it("says that a quiet stop did not reach the work", async () => {
    const { work } = setup({
      stop: async () => {
        throw new Error("offline");
      },
    });
    void work.ask("one");
    work.release();
    await expect(work.stop({ quiet: true })).rejects.toThrow("offline");
    expect(await work.nextNotice()).toMatchObject({ kind: "stop" });
  });

  it("does not count a lost connection as an attempt to tell", async () => {
    const { work, sent } = setup();
    void work.ask("one");
    work.release();
    sent[0]!.settle(done("Result."));
    await vi.advanceTimersByTimeAsync(0);
    for (let lost = 0; lost < 5; lost++) {
      expect((await work.nextNotice())?.text).toContain("Result.");
      work.disconnected();
    }
  });

  it("keeps news to itself for a moment after the owner asked it to wait", async () => {
    const { work, sent, ready } = setup();
    void work.ask("one");
    work.release();
    work.hold();
    sent[0]!.settle(done("Result."));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(work.hasNotice).toBe(false);
    expect(await work.nextNotice()).toBeUndefined();
    ready.mockClear();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(ready).toHaveBeenCalled();
    expect((await work.nextNotice())?.text).toContain("Result.");
  });

  it("says that a stop is not confirmed yet instead of waiting for it", async () => {
    const { work } = setup({ stop: () => new Promise(() => {}) });
    void work.ask("one");
    const stopped = work.stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await stopped).toEqual({ status: "stopping" });
  });

  it("names every kind of step in plain words, and no internal lookup", () => {
    for (const action of ["desktop.snapshot", "desktop.workflow", "mail.search", "git.status"]) {
      const step = workStep(action)!;
      expect(WORK_STEP_KINDS).toContain(step.kind);
      expect(step.doing).not.toContain(".");
    }
    expect(workStep("tools.describe")).toBeUndefined();
    expect(workStep("projects.organization.read")).toBeUndefined();
  });

  it("allows silence only for speech that nobody waits for", () => {
    const turn = { addressed: false, awaitsOwner: false };
    expect(silenceRefusal(turn)).toBeUndefined();
    expect(silenceRefusal({ ...turn, lastReply: "It is done.", transcript: "Evet anne" })).toBe(
      undefined,
    );
    expect(silenceRefusal({ ...turn, addressed: true })).toBeDefined();
    expect(silenceRefusal({ ...turn, awaitsOwner: true })).toBeDefined();
    expect(silenceRefusal({ ...turn, lastReply: "Hangi proje?" })).toBeDefined();
    expect(silenceRefusal({ ...turn, transcript: "Dur." })).toContain("stop_work");
  });
});
