import { describe, expect, it, vi } from "vitest";
import type {
  PullRequestRef,
  ReviewGuide,
  ReviewGuideSettings,
} from "../../../src/shared/model/host-contracts/pull-requests";
import type { GuideCheckoutInput } from "./guide-checkout";
import { ReviewGuideJobs, requireReviewGuides } from "./guide-job";
import { parseZeroContextHunks } from "./guide-normalize";
import { ReviewGuideStore } from "./guide-store";

const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
const BASE = "c".repeat(40);
const ref: PullRequestRef = { host: "github.com", repo: "acme/app", number: 7 };

const ANSWER = JSON.stringify({
  stops: [
    {
      title: "The loop",
      summary: "Adds a loop.",
      attention: null,
      excerpts: [{ path: "src/app.ts", side: "new", start: 1, end: 2, caption: "Loop" }],
      files: [],
      notes: [],
      questions: [],
    },
  ],
});
const PATCH = "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1,2 @@\n-a\n+b\n+c\n";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function memoryStorage() {
  const guides = new Map<string, ReviewGuide>();
  const settings = new Map<string, ReviewGuideSettings>();
  const key = (r: PullRequestRef) => `${r.repo.toLowerCase()}#${r.number}`;
  return {
    guides,
    guide: vi.fn(async (r: PullRequestRef) => guides.get(key(r))),
    putGuide: vi.fn(async (r: PullRequestRef, guide: ReviewGuide) => {
      guides.set(key(r), guide);
    }),
    settings: vi.fn(async (scope: string) => settings.get(scope)),
    putSettings: vi.fn(async (scope: string, value: ReviewGuideSettings) => {
      settings.set(scope, value);
    }),
    deleteSettings: vi.fn(async (scope: string) => settings.delete(scope)),
  };
}

function setup(options: { remotes?: Record<string, string> } = {}) {
  const storage = memoryStorage();
  const store = new ReviewGuideStore(storage);
  let head = HEAD;
  const answers: ReturnType<typeof deferred<string>>[] = [];
  const disposed: string[] = [];
  const checkouts: GuideCheckoutInput[] = [];
  const pullRequests = {
    detail: vi.fn(async () => ({
      headSha: head,
      title: "Add the loop",
      body: "Body",
      baseBranch: "main",
      headBranch: "loop",
      url: "https://github.com/acme/app/pull/7",
    })),
    activity: vi.fn(async () => ({ reviewThreads: [] })),
    changed: vi.fn(),
    notice: vi.fn(),
  };
  const checkout = vi.fn(async (input: GuideCheckoutInput) => {
    checkouts.push(input);
    return {
      dir: `/guides/${input.runId}/checkout`,
      baseSha: BASE,
      headSha: input.headSha,
      diff: async () => ({ files: ["src/app.ts"], hunks: parseZeroContextHunks(PATCH) }),
      patch: async () => PATCH,
      dispose: async () => {
        disposed.push(input.runId);
      },
    };
  });
  const generate = vi.fn(async (input: { signal: AbortSignal }) => {
    const answer = deferred<string>();
    answers.push(answer);
    input.signal.addEventListener("abort", () => answer.reject(input.signal.reason));
    return { output: await answer.promise, model: { harness: "claude", model: "haiku" } };
  });
  let runs = 0;
  const jobs = new ReviewGuideJobs({
    store,
    pullRequests: pullRequests as never,
    projectCwd: async () => "/project",
    remotes: async () => options.remotes ?? { origin: "Acme/App" },
    checkout,
    sweep: vi.fn(async () => 0),
    generate,
    now: () => 1_000,
    newRunId: () => `run${++runs}xxxxx`,
  });
  return {
    jobs,
    storage,
    store,
    pullRequests,
    checkout,
    checkouts,
    generate,
    answers,
    disposed,
    moveHead: (sha: string) => {
      head = sha;
    },
    enable: () => store.setSettings("p1", "global", { enabled: true }),
  };
}

describe("ReviewGuideJobs", () => {
  it("refuses while guides are off, the default", async () => {
    const s = setup();
    await expect(s.jobs.write("p1", ref)).rejects.toThrow(
      /^PULL_REQUEST_UNSUPPORTED: Review guides are off/,
    );
    expect(s.checkout).not.toHaveBeenCalled();
  });

  it("follows the project's own settings over the global ones", async () => {
    const s = setup();
    await s.enable();
    await s.store.setSettings("p1", "project", { enabled: false });
    await expect(s.jobs.write("p1", ref)).rejects.toThrow(/Review guides are off/);
    expect(await s.jobs.settings("p1")).toEqual({
      global: { enabled: true },
      project: { enabled: false },
    });
    expect((await s.jobs.setSettings("p1", "project", null)).project).toBeNull();
  });

  it("refuses a model of another provider in settings", async () => {
    const s = setup();
    await expect(
      s.jobs.setSettings("p1", "global", {
        enabled: true,
        model: { harness: "cursor", model: "x" },
      }),
    ).rejects.toThrow("Claude or Codex");
  });

  it("refuses a project that is not a checkout of the pull request's repository", async () => {
    const s = setup({ remotes: { origin: "someone/fork" } });
    await s.enable();
    await expect(s.jobs.write("p1", ref)).rejects.toThrow(
      /^PULL_REQUEST_UNSUPPORTED: This project is not a checkout of acme\/app/,
    );
    expect(s.checkout).not.toHaveBeenCalled();
  });

  it("fetches through the remote that names the repository, whatever it is called", async () => {
    const s = setup({
      remotes: {
        origin: "me/app",
        originRemote: "mine",
        upstream: "acme/app",
        upstreamRemote: "hub",
      },
    });
    await s.enable();
    await s.jobs.write("p1", ref);
    await vi.waitFor(() => expect(s.generate).toHaveBeenCalledTimes(1));
    expect(s.checkouts).toEqual([expect.objectContaining({ remote: "hub" })]);
    s.answers[0]!.resolve(ANSWER);
    await vi.waitFor(() => expect(s.disposed).toEqual(["run1xxxxx"]));
  });

  it("refuses a head other than the expected one", async () => {
    const s = setup();
    await s.enable();
    await expect(s.jobs.write("p1", ref, NEXT)).rejects.toThrow(/^PULL_REQUEST_HEAD_MOVED:/);
    expect(s.checkout).not.toHaveBeenCalled();
  });

  it("runs, joins a second write for the same head, saves and announces once", async () => {
    const s = setup();
    await s.enable();
    const first = await s.jobs.write("p1", ref, HEAD.toUpperCase());
    expect(first).toEqual({
      guide: null,
      currentHeadSha: HEAD,
      stale: false,
      run: { state: "running", headSha: HEAD, startedAt: 1_000 },
    });
    const second = await s.jobs.write("p2", { ...ref, repo: "ACME/app" });
    expect(second.run).toEqual(first.run);
    await vi.waitFor(() => expect(s.generate).toHaveBeenCalledTimes(1));
    expect(s.checkouts).toEqual([
      expect.objectContaining({
        cwd: "/project",
        remote: "origin",
        number: 7,
        baseBranch: "main",
        headSha: HEAD,
        runId: "run1xxxxx",
      }),
    ]);
    s.answers[0]!.resolve(`Sure:\n${ANSWER}`);
    await vi.waitFor(() => expect(s.pullRequests.notice).toHaveBeenCalledTimes(2));
    expect(s.disposed).toEqual(["run1xxxxx"]);
    expect(s.pullRequests.changed).toHaveBeenCalledWith(ref, new Set(["p1", "p2"]), "guide", [
      "guide",
    ]);
    expect(s.pullRequests.notice).toHaveBeenCalledWith("p1", {
      version: 1,
      linkId: "review-guide:run1xxxxx",
      ref,
      url: "https://github.com/acme/app/pull/7",
      outcome: "completed",
      summary: "Review guide ready for acme/app#7.",
      headSha: HEAD,
      events: [],
    });
    const read = await s.jobs.get("p1", ref);
    expect(read.run).toBeNull();
    expect(read.stale).toBe(false);
    expect(read.guide).toMatchObject({
      headSha: HEAD,
      generatedAt: 1_000,
      model: { harness: "claude", model: "haiku" },
      stops: [{ title: "The loop", excerpts: [{ start: 1, end: 2 }] }],
    });
  });

  it("marks a saved guide stale after a push, and a newer head replaces the running run", async () => {
    const s = setup();
    await s.enable();
    await s.jobs.write("p1", ref);
    await vi.waitFor(() => expect(s.generate).toHaveBeenCalledTimes(1));
    s.answers[0]!.resolve(ANSWER);
    await vi.waitFor(() => expect(s.pullRequests.notice).toHaveBeenCalledTimes(1));

    s.moveHead(NEXT);
    expect(await s.jobs.get("p1", ref)).toMatchObject({
      currentHeadSha: NEXT,
      stale: true,
      run: null,
      guide: { headSha: HEAD },
    });

    const second = await s.jobs.write("p1", ref);
    expect(second.run).toMatchObject({ state: "running", headSha: NEXT });
    await vi.waitFor(() => expect(s.generate).toHaveBeenCalledTimes(2));
    s.moveHead(HEAD);
    // The head went back while the run for NEXT was writing: a new run replaces it silently.
    const third = await s.jobs.write("p1", ref);
    expect(third.run).toMatchObject({ state: "running", headSha: HEAD });
    await vi.waitFor(() => expect(s.disposed).toContain("run2xxxxx"));
    await vi.waitFor(() => expect(s.generate).toHaveBeenCalledTimes(3));
    expect(s.pullRequests.notice).toHaveBeenCalledTimes(1);
    s.answers[2]!.resolve(ANSWER);
    await vi.waitFor(() => expect(s.pullRequests.notice).toHaveBeenCalledTimes(2));
  });

  it("records a failed run, announces it and drops the failure on the next write", async () => {
    const s = setup();
    await s.enable();
    await s.jobs.write("p1", ref);
    await vi.waitFor(() => expect(s.generate).toHaveBeenCalledTimes(1));
    s.answers[0]!.resolve("I could not do it.");
    await vi.waitFor(() => expect(s.pullRequests.notice).toHaveBeenCalledTimes(1));
    expect(s.pullRequests.notice.mock.calls[0]![1]).toMatchObject({
      outcome: "failed",
      summary: "Review guide failed for acme/app#7: The model's answer held no JSON object.",
    });
    expect(s.disposed).toEqual(["run1xxxxx"]);
    expect((await s.jobs.get("p1", ref)).run).toEqual({
      state: "failed",
      headSha: HEAD,
      failedAt: 1_000,
      detail: "The model's answer held no JSON object.",
    });
    expect((await s.jobs.write("p1", ref)).run).toMatchObject({ state: "running" });
  });

  it("fails the run when the head moved while the checkout fetched", async () => {
    const s = setup();
    await s.enable();
    s.checkout.mockRejectedValueOnce(
      new Error("PULL_REQUEST_HEAD_MOVED: The pull request got new commits."),
    );
    await s.jobs.write("p1", ref);
    await vi.waitFor(() => expect(s.pullRequests.notice).toHaveBeenCalledTimes(1));
    expect((await s.jobs.get("p1", ref)).run).toMatchObject({
      state: "failed",
      detail: expect.stringMatching(/^PULL_REQUEST_HEAD_MOVED:/),
    });
    expect(s.generate).not.toHaveBeenCalled();
  });

  it("stops runs on close without announcing them, and refuses new ones", async () => {
    const s = setup();
    await s.enable();
    await s.jobs.write("p1", ref);
    await vi.waitFor(() => expect(s.generate).toHaveBeenCalledTimes(1));
    await s.jobs.close();
    expect(s.disposed).toEqual(["run1xxxxx"]);
    expect(s.pullRequests.notice).not.toHaveBeenCalled();
    expect(s.storage.putGuide).not.toHaveBeenCalled();
    await expect(s.jobs.write("p1", ref)).rejects.toThrow(/stopping/);
  });

  it("is required by its callers", () => {
    expect(() => requireReviewGuides({})).toThrow(/^PULL_REQUEST_UNSUPPORTED:/);
    const jobs = setup().jobs;
    expect(requireReviewGuides({ reviewGuides: jobs })).toBe(jobs);
  });
});
