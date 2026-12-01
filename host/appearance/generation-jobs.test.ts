import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  AppearanceJobs,
  type AppearanceJobResult,
  type AppearanceJobStart,
} from "./generation-jobs";

vi.mock("./create-design", () => ({ createAppearanceDesign: vi.fn() }));
vi.mock("./theme-suggestions", () => ({ generateThemeSuggestions: vi.fn() }));

const params = (extra: Partial<AppearanceJobStart> = {}): AppearanceJobStart => ({
  jobId: randomUUID(),
  kind: "image",
  name: "Lake",
  prompt: "A quiet lake",
  harness: "codex",
  model: "auto",
  ...extra,
});
const result: AppearanceJobResult = {
  design: { kind: "image", name: "Background", path: "/tmp/background-1.png" },
};
const unwatched = () => () => {};
const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  let now = 1_000;
  const runs: {
    signal: AbortSignal;
    resolve: (value: AppearanceJobResult) => void;
    reject: (error: Error) => void;
  }[] = [];
  const run = vi.fn(
    (_params: AppearanceJobStart, signal: AbortSignal) =>
      new Promise<AppearanceJobResult>((resolve, reject) => {
        runs.push({ signal, resolve, reject });
      }),
  );
  return {
    jobs: new AppearanceJobs(run, () => now),
    run,
    runs,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("answers at once and keeps the work running without any open request", async () => {
  const { jobs, runs, advance } = harness();
  const input = params();
  expect(jobs.start(input, "owner", unwatched)).toMatchObject({
    jobId: input.jobId,
    status: "running",
    imageProvider: "codex",
  });
  // Far past every RPC deadline, which used to end the generation after 120 s.
  advance(500_000);
  expect(jobs.list("owner").jobs[0].status).toBe("running");
  expect(() => jobs.result(input.jobId, "owner")).toThrow("no longer available");
  runs[0].resolve(result);
  await settle();
  expect(jobs.list("owner").jobs[0].status).toBe("done");
  expect(jobs.result(input.jobId, "owner")).toEqual(result);
});

it("never starts the same job twice, even after it finished", async () => {
  const { jobs, run, runs } = harness();
  const input = params();
  jobs.start(input, "owner", unwatched);
  expect(jobs.start(input, "owner", unwatched).status).toBe("running");
  runs[0].resolve(result);
  await settle();
  expect(jobs.start(input, "owner", unwatched).status).toBe("done");
  expect(run).toHaveBeenCalledOnce();
});

it("shows the provider's own reason when a generation fails", async () => {
  const { jobs, runs } = harness();
  jobs.start(params(), "owner", unwatched);
  runs[0].reject(new Error("Not signed in."));
  await settle();
  expect(jobs.list("owner").jobs[0]).toMatchObject({ status: "failed", error: "Not signed in." });
});

it("cancels only the owner's job and ignores a result that arrives later", async () => {
  const { jobs, runs } = harness();
  const input = params();
  jobs.start(input, "owner", unwatched);
  expect(jobs.cancel(input.jobId, "other")).toEqual({ status: null });
  expect(runs[0].signal.aborted).toBe(false);
  expect(jobs.cancel(input.jobId, "owner")).toEqual({ status: "cancelled" });
  expect(runs[0].signal.aborted).toBe(true);
  runs[0].resolve(result);
  await settle();
  expect(jobs.list("owner").jobs[0].status).toBe("cancelled");
  expect(() => jobs.result(input.jobId, "owner")).toThrow("no longer available");
});

it("keeps a finished job finished when the cancel arrives too late", async () => {
  const { jobs, runs } = harness();
  const input = params();
  jobs.start(input, "owner", unwatched);
  runs[0].resolve(result);
  await settle();
  expect(jobs.cancel(input.jobId, "owner")).toEqual({ status: "done" });
  expect(jobs.result(input.jobId, "owner")).toEqual(result);
});

it("does not spend anything when the cancel arrives before the start", () => {
  const { jobs, run } = harness();
  const input = params();
  jobs.cancel(input.jobId, "owner");
  expect(jobs.start(input, "owner", unwatched).status).toBe("cancelled");
  expect(run).not.toHaveBeenCalled();
});

it("aborts through its authority and releases the watch once the run settles", async () => {
  const { jobs, runs } = harness();
  const release = vi.fn();
  let abort = () => {};
  jobs.start(params(), "owner", (stop) => {
    abort = stop;
    return release;
  });
  abort();
  expect(runs[0].signal.aborted).toBe(true);
  expect(release).not.toHaveBeenCalled();
  runs[0].reject(new Error("aborted"));
  await settle();
  expect(release).toHaveBeenCalledOnce();
  expect(jobs.list("owner").jobs[0].status).toBe("cancelled");
});

it("counts a cancelled run until its provider work stops", async () => {
  const { jobs, runs } = harness();
  const inputs = Array.from({ length: 4 }, () => params());
  for (const input of inputs) jobs.start(input, "owner", unwatched);
  jobs.cancel(inputs[0].jobId, "owner");
  expect(jobs.dismiss(inputs[0].jobId, "owner")).toEqual({ dismissed: false });
  expect(() => jobs.start(params(), "owner", unwatched)).toThrow("Too many generations");
  expect(jobs.start(params(), "other", unwatched).status).toBe("running");
  runs[0].reject(new Error("aborted"));
  await settle();
  expect(jobs.start(params(), "owner", unwatched).status).toBe("running");
});

it("keeps jobs private to their owner, dismisses settled ones and forgets old results", async () => {
  const { jobs, runs, advance } = harness();
  const first = params();
  const second = params();
  jobs.start(first, "owner", unwatched);
  jobs.start(second, "owner", unwatched);
  expect(jobs.list("other").jobs).toEqual([]);
  expect(jobs.list("owner").jobs.map((job) => job.jobId)).toEqual([second.jobId, first.jobId]);
  expect(jobs.dismiss(first.jobId, "owner")).toEqual({ dismissed: false });
  for (const run of runs) run.resolve(result);
  await settle();
  expect(() => jobs.result(first.jobId, "other")).toThrow("no longer available");
  expect(jobs.dismiss(first.jobId, "owner")).toEqual({ dismissed: true });
  expect(jobs.list("owner").jobs).toHaveLength(1);
  advance(24 * 60 * 60_000 - 1);
  expect(jobs.result(second.jobId, "owner")).toEqual(result);
  advance(1);
  expect(jobs.list("owner").jobs).toEqual([]);
});

it("never drops an unread result and refuses new work at the limit instead", async () => {
  const { jobs, run, runs, advance } = harness();
  const inputs = Array.from({ length: 48 }, () => params());
  for (const [index, input] of inputs.entries()) {
    jobs.start(input, "owner", unwatched);
    runs[index].resolve(result);
    await settle();
  }
  expect(jobs.list("owner").jobs).toHaveLength(48);
  expect(() => jobs.start(params(), "owner", unwatched)).toThrow("Too many finished results");
  expect(run).toHaveBeenCalledTimes(48);
  // Repeating a known start is still answered, and another device has its own limit.
  expect(jobs.start(inputs[0], "owner", unwatched).status).toBe("done");
  expect(jobs.start(params(), "other", unwatched).status).toBe("running");
  // A reply can get lost, so a read result stays protected for an hour.
  for (const input of inputs) jobs.result(input.jobId, "owner");
  advance(60 * 60_000 - 1);
  expect(jobs.list("owner").jobs).toHaveLength(48);
  advance(1);
  expect(jobs.list("owner").jobs).toHaveLength(12);
  expect(jobs.start(params(), "owner", unwatched).status).toBe("running");
});

it("rejects a prompt that is too long for its kind before any provider work", () => {
  const { jobs, run } = harness();
  const prompt = "x".repeat(601);
  expect(() => jobs.start(params({ prompt }), "owner", unwatched)).toThrow("at most 600");
  expect(() => jobs.start(params({ kind: "themes", prompt }), "owner", unwatched)).toThrow(
    "at most 500",
  );
  expect(jobs.start(params({ kind: "scene", prompt }), "owner", unwatched).status).toBe("running");
  expect(run).toHaveBeenCalledOnce();
});
