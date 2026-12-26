// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Params = { jobId: string; kind: string; name: string; prompt: string };
type Job = Params & { status: string; startedAt: number; error?: string };
const host = vi.hoisted(() => ({
  jobs: new Map<string, Record<string, unknown>>(),
  results: new Map<string, unknown>(),
  calls: [] as string[],
  /** Runs before a call; a throw is a lost connection. */
  before: (_method: string) => {},
  /** Runs after the Host did its work; a throw loses only the reply. */
  after: (_method: string) => {},
}));
const media = vi.hoisted(() => ({ add: vi.fn() }));
const machines = vi.hoisted(() => ({ list: [] as { id: string; environmentId: string }[] }));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
  invoke: vi.fn(async (command: string) =>
    command === "remote_machines" ? machines.list : "/stored.html",
  ),
}));
vi.mock("../../connections/public/localSync", () => ({ isLocalSyncMachine: () => true }));
vi.mock("../../connections/public/connections", () => ({
  remoteRequest: vi.fn(async (_machine: string, method: string, params: Params) => {
    host.calls.push(method);
    host.before(method);
    const job = host.jobs.get(params.jobId) as Job | undefined;
    let reply: unknown;
    if (method === "appearance.jobs.start") {
      const { jobId, kind, name, prompt } = params;
      const started = { jobId, kind, name, prompt, status: "running", startedAt: 1 };
      host.jobs.set(jobId, started);
      reply = started;
    } else if (method === "appearance.jobs.list") reply = { jobs: [...host.jobs.values()] };
    else if (method === "appearance.jobs.result") reply = host.results.get(params.jobId);
    else if (method === "appearance.jobs.cancel") {
      if (job?.status === "running") job.status = "cancelled";
      reply = { status: job?.status ?? null };
    } else reply = { dismissed: host.jobs.delete(params.jobId) };
    host.after(method);
    return reply;
  }),
}));
vi.mock("../../projects/public/chatBackground", () => ({
  saveChatBackgroundFrom: async (path: string) => `/stored${path}`,
  validateChatBackgroundMedia: async () => undefined,
}));
vi.mock("../model/backgroundLibrary", () => ({
  addBackgroundLibraryImage: media.add,
  libraryImageSrc: (image: { path: string }) => image.path,
}));

const jobs = await import("./appearanceJobs");
const drafts = await import("./designDrafts");
const session = await import("../ui/appearance/controls/themeGeneratorSession");

const request = { name: "Lake", prompt: "A lake", harness: "codex", model: "auto" } as const;
const start = (kind: "image" | "themes" = "image", placement = {}) =>
  jobs.startAppearanceJob({ ...request, kind }, placement);
const view = (id: string) => jobs.readAppearanceJobs().find((job) => job.jobId === id);
const count = (method: string) => host.calls.filter((call) => call === method).length;
const poll = () => vi.advanceTimersByTimeAsync(2_100);
/** A job the Host already has, whoever started it. */
function hold(id: string) {
  const { name, prompt } = request;
  host.jobs.set(id, { jobId: id, kind: "image", name, prompt, status: "running", startedAt: 1 });
}
function finish(id: string, path = "/drawn.png") {
  Object.assign(host.jobs.get(id)!, { status: "done" });
  host.results.set(id, { design: { kind: "image", name: "Drawn", path } });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  machines.list = [{ id: "local", environmentId: "local" }];
  host.jobs.clear();
  host.results.clear();
  host.calls.length = 0;
  host.before = () => {};
  host.after = () => {};
  media.add.mockReset();
  media.add.mockImplementation(async (path: string) => ({ id: path, path }));
  jobs.resetAppearanceJobs();
  session.resetGeneratorSession();
});
afterEach(() => {
  jobs.resetAppearanceJobs();
  vi.useRealTimers();
});

it("follows a long generation to its result and then stops polling", async () => {
  const id = start();
  await vi.advanceTimersByTimeAsync(200_000);
  expect(view(id)?.phase).toBe("running");
  finish(id);
  await poll();
  expect(view(id)?.phase).toBe("done");
  expect(drafts.readDraftSlot("image")?.draft.path).toBe("/stored/drawn.png");
  // Nothing is saved or applied by itself, and cleanup still knows the draft's file.
  expect(drafts.readDraftSlot("image")?.dirty).toBe(true);
  expect(session.generatorSessionStrings()).toContain("/stored/drawn.png");
  const reads = count("appearance.jobs.list");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(count("appearance.jobs.list")).toBe(reads);
});

it("keeps a job whose start reply was lost and never starts it again", async () => {
  host.after = (method) => {
    if (method === "appearance.jobs.start") throw new Error("connection lost");
  };
  const id = start();
  await poll();
  await poll();
  expect(view(id)).toMatchObject({ phase: "running", confirmed: true, startError: undefined });
  expect(count("appearance.jobs.start")).toBe(1);
});

it("fails a start the Host never got, and blocks one that arrives late", async () => {
  host.before = (method) => {
    if (method === "appearance.jobs.start") throw new Error("Too many generations");
  };
  const id = start();
  await poll();
  expect(view(id)).toMatchObject({ phase: "failed", detail: "Too many generations" });
  expect(count("appearance.jobs.start")).toBe(1);
  expect(count("appearance.jobs.cancel")).toBe(1);
});

it("keeps the last known state while the Host is offline", async () => {
  const id = start();
  await poll();
  host.before = () => {
    throw new Error("offline");
  };
  await vi.advanceTimersByTimeAsync(30_000);
  expect(view(id)?.phase).toBe("running");
  host.before = () => {};
  finish(id);
  await poll();
  expect(view(id)?.phase).toBe("done");
});

it("fails at once when nothing was sent or the Host does not know the method", async () => {
  machines.list = [];
  const unsent = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(view(unsent)).toMatchObject({
    phase: "failed",
    detail: "bycoda unavailable on this computer",
  });
  expect(host.calls).toEqual([]);

  machines.list = [{ id: "local", environmentId: "local" }];
  host.before = () => {
    throw new Error("Unsupported host method");
  };
  const unsupported = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(view(unsupported)).toMatchObject({ phase: "failed" });
  expect(view(unsupported)?.unresolved).toBeUndefined();
});

it("never shows an unanswered start as running forever, and never starts it twice", async () => {
  let offline = true;
  host.before = (method) => {
    if (offline && method !== "appearance.jobs.start") throw new Error("offline");
  };
  host.after = (method) => {
    if (method === "appearance.jobs.start") throw new Error("connection lost");
  };
  const id = start();
  await poll();
  expect(view(id)).toMatchObject({
    phase: "running",
    waiting: true,
    startError: "connection lost",
  });
  await vi.advanceTimersByTimeAsync(40_000);
  expect(view(id)).toMatchObject({
    phase: "failed",
    unresolved: true,
    detail: "connection lost",
  });
  jobs.markAppearanceJobsSeen();
  // Retry only asks again, because the first start may still be running.
  expect(jobs.retryAppearanceJob(view(id)!)).toBe(true);
  expect(count("appearance.jobs.start")).toBe(1);

  offline = false;
  finish(id);
  await vi.advanceTimersByTimeAsync(16_000);
  expect(view(id)).toMatchObject({ phase: "done", draft: { path: "/stored/drawn.png" } });
  expect(view(id)?.unresolved).toBeUndefined();
  expect(localStorage.getItem("bycoda.appearanceJobsSeen.v1")).not.toContain(id);
  expect(count("appearance.jobs.start")).toBe(1);
});

it("brings back a dismissed unanswered job if the Host has it after all", async () => {
  let offline = true;
  host.before = (method) => {
    if (offline && method !== "appearance.jobs.start") throw new Error("offline");
  };
  host.after = (method) => {
    if (method === "appearance.jobs.start") throw new Error("connection lost");
  };
  const id = start();
  await vi.advanceTimersByTimeAsync(40_000);
  await jobs.dismissAppearanceJob(id);
  expect(view(id)).toBeUndefined();
  offline = false;
  finish(id);
  await vi.advanceTimersByTimeAsync(16_000);
  expect(view(id)).toMatchObject({ phase: "done", hostDone: true });
});

it("shows a confirmed job as waiting while the Host is silent", async () => {
  const id = start();
  await poll();
  host.before = () => {
    throw new Error("offline");
  };
  await vi.advanceTimersByTimeAsync(40_000);
  expect(view(id)).toMatchObject({ phase: "running", waiting: true });
  host.before = () => {};
  await poll();
  expect(view(id)?.phase).toBe("running");
  expect(view(id)?.waiting).toBeUndefined();
});

it("keeps a result that finished while a missing start was being cancelled", async () => {
  let id = "";
  host.before = (method) => {
    if (method === "appearance.jobs.start") throw new Error("connection lost");
    if (method !== "appearance.jobs.cancel") return;
    // The delayed start arrived after the list was read, and it has already finished.
    hold(id);
    finish(id);
  };
  id = start();
  await poll();
  await poll();
  expect(view(id)).toMatchObject({ phase: "done", draft: { path: "/stored/drawn.png" } });
  expect(count("appearance.jobs.start")).toBe(1);
});

it("follows a removal in another window instead of reporting a failure", async () => {
  const stop = jobs.recoverAppearanceJobs();
  const id = start();
  await poll();
  host.jobs.clear();
  const key = "bycoda.appearanceJobsDismissed.v1";
  localStorage.setItem(key, id);
  await poll();
  expect(view(id)).toBeUndefined();

  const other = start();
  await poll();
  localStorage.setItem(key, other);
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(view(other)).toBeUndefined();
  stop();
});

it("keeps every unread result, even when there are many", async () => {
  for (let index = 0; index < 60; index++) {
    const id = crypto.randomUUID();
    hold(id);
    finish(id);
  }
  jobs.recoverAppearanceJobs()();
  await poll();
  expect(jobs.readAppearanceJobs()).toHaveLength(60);
});

it("lets Retry generate again once the Host no longer has the result", async () => {
  const id = start();
  await poll();
  finish(id);
  host.before = (method) => {
    if (method !== "appearance.jobs.result") return;
    host.jobs.delete(id);
    throw new Error("This result is no longer available. Generate it again.");
  };
  await poll();
  expect(view(id)).toMatchObject({ phase: "failed", hostDone: false });
  jobs.retryAppearanceJob(view(id)!);
  expect(count("appearance.jobs.start")).toBe(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(count("appearance.jobs.start")).toBe(2);
});

it("says so when the Host no longer has a running job", async () => {
  const id = start();
  await poll();
  host.jobs.clear();
  await poll();
  expect(view(id)?.phase).toBe("failed");
  // A restart is only one possible reason, so the message does not claim one.
  expect(view(id)?.detail).toContain("no longer on bycoda");
  expect(count("appearance.jobs.start")).toBe(1);
});

it("shows a job the Host restart interrupted and starts a new one only on Retry", async () => {
  const id = start();
  await poll();
  Object.assign(host.jobs.get(id)!, { status: "failed", interrupted: true, error: "stopped" });
  await poll();
  expect(view(id)).toMatchObject({ phase: "failed", interrupted: true });
  expect(view(id)?.detail).toContain("can cost money again");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(count("appearance.jobs.start")).toBe(1);
  expect(jobs.retryAppearanceJob(view(id)!)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(count("appearance.jobs.start")).toBe(2);
  // It is a new attempt with its own id.
  expect(host.jobs.has(id)).toBe(false);
});

it("keeps the interrupted state after an app reload, when Retry can only fill the prompt", async () => {
  const id = crypto.randomUUID();
  hold(id);
  Object.assign(host.jobs.get(id)!, { status: "failed", interrupted: true, error: "stopped" });
  jobs.recoverAppearanceJobs()();
  await poll();
  expect(view(id)).toMatchObject({ phase: "failed", interrupted: true });
  expect(jobs.retryAppearanceJob(view(id)!)).toBe(false);
  expect(count("appearance.jobs.start")).toBe(0);
});

it("says when the Host could not save a result", async () => {
  const id = start();
  await poll();
  finish(id);
  Object.assign(host.jobs.get(id)!, { error: "disk full" });
  await poll();
  expect(view(id)).toMatchObject({ phase: "done", unsaved: true });
});

it("follows an unsaved result until the Host has saved it, and then stops polling", async () => {
  const id = start();
  await poll();
  finish(id);
  Object.assign(host.jobs.get(id)!, { error: "disk full" });
  await poll();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(view(id)).toMatchObject({ phase: "done", unsaved: true });
  delete host.jobs.get(id)!.error;
  await vi.advanceTimersByTimeAsync(16_000);
  expect(view(id)).toMatchObject({ phase: "done", unsaved: false });
  const reads = count("appearance.jobs.list");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(count("appearance.jobs.list")).toBe(reads);
  // The result was read and placed only once.
  expect(count("appearance.jobs.result")).toBe(1);
});

it("says that a damaged result needs a new paid try, and starts it only on Retry", async () => {
  const id = start();
  await poll();
  finish(id);
  host.before = (method) => {
    if (method !== "appearance.jobs.result") return;
    Object.assign(host.jobs.get(id)!, { status: "failed", damaged: true, error: "damaged" });
    throw new Error("damaged");
  };
  await poll();
  expect(view(id)).toMatchObject({ phase: "failed", damaged: true, hostDone: false });
  expect(view(id)?.detail).toContain("can cost money again");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(count("appearance.jobs.start")).toBe(1);
  expect(jobs.retryAppearanceJob(view(id)!)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(count("appearance.jobs.start")).toBe(2);
});

it("recovers jobs after a reload and waits for Open before it reads a result", async () => {
  const id = start();
  await poll();
  finish(id);
  jobs.resetAppearanceJobs();
  session.resetGeneratorSession();
  jobs.recoverAppearanceJobs();
  await poll();
  expect(view(id)).toMatchObject({ phase: "done", hostDone: true });
  expect(count("appearance.jobs.result")).toBe(0);
  expect(drafts.readDraftSlot("image")).toBeUndefined();
  const content = await jobs.loadAppearanceResult(id);
  expect(content.draft?.path).toBe("/stored/drawn.png");
  expect(count("appearance.jobs.start")).toBe(1);
});

it("never replaces a draft with unsaved edits", async () => {
  const id = start();
  await poll();
  const edited = { kind: "image" as const, name: "Mine", prompt: "", path: "/mine.png", look: {} };
  drafts.writeDraftSlot("image", { draft: edited, dirty: true });
  finish(id);
  await poll();
  expect(view(id)).toMatchObject({ phase: "done", draft: { path: "/stored/drawn.png" } });
  expect(drafts.readDraftSlot("image")?.draft.name).toBe("Mine");
});

it("replaces an untouched result, which its own job can still open", async () => {
  const first = start();
  await poll();
  finish(first, "/first.png");
  await poll();
  const second = start();
  await poll();
  finish(second, "/second.png");
  await poll();
  expect(drafts.readDraftSlot("image")?.draft.path).toBe("/stored/second.png");
  expect((await jobs.loadAppearanceResult(first)).draft?.path).toBe("/stored/first.png");
});

it("puts a drawing on its look and never in the image draft", async () => {
  const current = start("image", { look: { index: 1 } });
  await poll();
  finish(current, "/current.png");
  await poll();
  expect(media.add).toHaveBeenCalledTimes(1);
  expect(session.readGeneratorValue("chipImages", {})).toEqual({
    1: { status: "done", image: { id: "/current.png", path: "/current.png" } },
  });
  expect(drafts.readDraftSlot("image")).toBeUndefined();
});

it("retries a failed sign-in with the account chosen now and keeps the message", async () => {
  const id = start("image", { message: "Darker" });
  await poll();
  Object.assign(host.jobs.get(id)!, { status: "failed", error: "OAuth session expired" });
  await poll();
  const other = { harness: "claude" as const, model: "claude:sonnet", providerAccountId: "two" };
  expect(jobs.retryAppearanceJob(view(id)!, other)).toBe(true);
  expect(jobs.readAppearanceJobs()).toHaveLength(1);
  expect(jobs.readAppearanceJobs()[0]).toMatchObject({
    phase: "running",
    message: "Darker",
    request: other,
  });
});

it("reads a finished result again instead of paying for a new generation", async () => {
  const id = start();
  await poll();
  finish(id);
  host.before = (method) => {
    if (method === "appearance.jobs.result") throw new Error("connection lost");
  };
  await poll();
  expect(view(id)).toMatchObject({ phase: "failed", hostDone: true });
  host.before = () => {};
  expect(jobs.retryAppearanceJob(view(id)!)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(view(id)?.phase).toBe("done");
  expect(count("appearance.jobs.start")).toBe(1);
});

it("cancels, reports an unconfirmed cancel, and accepts a job that finished first", async () => {
  const id = start();
  await poll();
  host.before = (method) => {
    if (method === "appearance.jobs.cancel") throw new Error("offline");
  };
  await jobs.cancelAppearanceJob(id);
  expect(view(id)).toMatchObject({ phase: "running", cancelFailed: true, detail: "offline" });
  host.before = () => {};
  await jobs.cancelAppearanceJob(id);
  expect(view(id)?.phase).toBe("cancelled");

  const late = start();
  await poll();
  finish(late);
  await jobs.cancelAppearanceJob(late);
  await poll();
  expect(view(late)?.phase).toBe("done");
});

it("puts the job that settled last first, even when it started earlier", async () => {
  const older = start();
  const newer = start();
  await poll();
  expect(jobs.readAppearanceJobs().map((job) => job.jobId)).toEqual([newer, older]);
  await jobs.cancelAppearanceJob(older);
  expect(jobs.readAppearanceJobs().map((job) => job.jobId)).toEqual([older, newer]);
});

it("keeps a dismissed job away even when the Host could not forget it", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const id = start();
  await poll();
  finish(id);
  await poll();
  host.before = (method) => {
    if (method === "appearance.jobs.dismiss") throw new Error("offline");
  };
  await jobs.dismissAppearanceJob(id);
  start();
  await poll();
  expect(view(id)).toBeUndefined();
});

it("dismisses again, also after a reload, until the Host lets go of the job", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const id = start();
  await poll();
  finish(id);
  await poll();
  let offline = true;
  host.before = (method) => {
    if (offline && method === "appearance.jobs.dismiss") throw new Error("offline");
  };
  await jobs.dismissAppearanceJob(id);
  await vi.advanceTimersByTimeAsync(16_000);
  expect(count("appearance.jobs.dismiss")).toBeGreaterThan(1);
  expect(host.jobs.has(id)).toBe(true);

  jobs.resetAppearanceJobs();
  session.resetGeneratorSession();
  offline = false;
  jobs.recoverAppearanceJobs()();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(host.jobs.has(id)).toBe(false);
  expect(view(id)).toBeUndefined();
  const reads = count("appearance.jobs.list");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(count("appearance.jobs.list")).toBe(reads);
});
