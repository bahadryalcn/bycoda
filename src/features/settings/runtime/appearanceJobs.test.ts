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

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
  invoke: vi.fn(async (command: string) =>
    command === "remote_machines" ? [{ id: "local", environmentId: "local" }] : "/stored.html",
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
vi.mock("../model/backgroundLibrary", () => ({ addBackgroundLibraryImage: media.add }));

const jobs = await import("./appearanceJobs");
const drafts = await import("./designDrafts");
const session = await import("../ui/appearance/controls/themeGeneratorSession");

const request = { name: "Lake", prompt: "A lake", harness: "codex", model: "auto" } as const;
const start = (kind: "image" | "themes" = "image", placement = {}) =>
  jobs.startAppearanceJob({ ...request, kind }, placement);
const view = (id: string) => jobs.readAppearanceJobs().find((job) => job.jobId === id);
const count = (method: string) => host.calls.filter((call) => call === method).length;
const poll = () => vi.advanceTimersByTimeAsync(2_100);
function finish(id: string, path = "/drawn.png") {
  Object.assign(host.jobs.get(id)!, { status: "done" });
  host.results.set(id, { design: { kind: "image", name: "Drawn", path } });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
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

it("says so when a Host restart lost a running job", async () => {
  const id = start();
  await poll();
  host.jobs.clear();
  await poll();
  expect(view(id)?.phase).toBe("failed");
  expect(view(id)?.detail).toContain("restarted");
  expect(count("appearance.jobs.start")).toBe(1);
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

it("puts a drawing on its card, or only in the library when the list has changed", async () => {
  const batch = session.generatorSession.batch();
  const current = start("image", { look: { batch, index: 1 } });
  const older = start("image", { look: { batch: batch - 1, index: 0 } });
  await poll();
  finish(current, "/current.png");
  finish(older, "/older.png");
  await poll();
  expect(media.add).toHaveBeenCalledTimes(2);
  expect(session.readGeneratorValue("chipImages", {})).toEqual({
    1: { status: "done", image: { id: "/current.png", path: "/current.png" } },
  });
  expect(view(older)?.image?.path).toBe("/older.png");
  expect(drafts.readDraftSlot("image")).toBeUndefined();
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
