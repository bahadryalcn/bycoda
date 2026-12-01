import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AppearanceJobs,
  type AppearanceJobEnd,
  type AppearanceJobResult,
  type AppearanceJobStart,
} from "./generation-jobs";
import { AppearanceJobStore } from "./job-store";

vi.mock("./create-design", () => ({ createAppearanceDesign: vi.fn() }));
vi.mock("./theme-suggestions", () => ({ generateThemeSuggestions: vi.fn() }));

const params = (extra: Partial<AppearanceJobStart> = {}): AppearanceJobStart => ({
  jobId: randomUUID(),
  kind: "scene",
  name: "Lake",
  prompt: "A quiet lake",
  harness: "codex",
  model: "auto",
  ...extra,
});
const result: AppearanceJobResult = {
  design: { kind: "scene", name: "Lake", html: "<canvas></canvas>" },
};
const unwatched = () => () => {};

let root: string;
let directory: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "appearance-jobs-"));
  directory = join(root, "jobs");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  // A record may still be on its way to disk.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

function harness(store = new AppearanceJobStore(directory)) {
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
  const jobs = new AppearanceJobs(store, run, () => now);
  return {
    store,
    jobs,
    run,
    runs,
    advance: (ms: number) => {
      now += ms;
    },
    status: async (jobId: string, owner = "owner") =>
      (await jobs.list(owner)).jobs.find((job) => job.jobId === jobId)?.status,
  };
}
type Harness = ReturnType<typeof harness>;

async function finished(host: Harness, input = params(), value = result) {
  await host.jobs.start(input, "owner", unwatched);
  host.runs.at(-1)!.resolve(value);
  await vi.waitFor(async () => expect(await host.status(input.jobId)).toBe("done"), {
    interval: 2,
  });
  return input;
}
const records = async () =>
  (await readdir(directory)).filter(
    (name) => name.endsWith(".json") && !name.endsWith(".result.json"),
  );
/** The job's record on disk, once it has the given status. */
const saved = (jobId: string, status: string) =>
  vi.waitFor(async () => {
    const name = (await records()).find((entry) => entry.includes(jobId))!;
    const record = JSON.parse(await readFile(join(directory, name), "utf8"));
    expect(record.job.status).toBe(status);
    return record;
  });

it("answers once the job is saved and keeps the work running without any open request", async () => {
  const host = harness();
  const input = params({ kind: "image" });
  expect(await host.jobs.start(input, "owner", unwatched)).toMatchObject({
    jobId: input.jobId,
    status: "running",
    imageProvider: "codex",
  });
  // Far past every RPC deadline, which used to end the generation after 120 s.
  host.advance(500_000);
  expect(await host.status(input.jobId)).toBe("running");
  await expect(host.jobs.result(input.jobId, "owner")).rejects.toThrow("no longer available");
});

it("saves the id before any provider work, and pays for nothing when that fails", async () => {
  const host = harness();
  let release = () => {};
  const write = host.store.saveRecord.bind(host.store);
  const save = vi.spyOn(host.store, "saveRecord").mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => (release = resolve));
    await write(...args);
  });
  const first = host.jobs.start(params(), "owner", unwatched);
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(host.run).not.toHaveBeenCalled();
  release();
  await first;
  expect(host.run).toHaveBeenCalledOnce();

  save.mockRejectedValueOnce(new Error("disk full"));
  const input = params();
  await expect(host.jobs.start(input, "owner", unwatched)).rejects.toThrow("was not started");
  expect(host.run).toHaveBeenCalledOnce();
  expect(await host.status(input.jobId)).toBeUndefined();
});

it("never starts the same job twice, even at the same time or after it finished", async () => {
  const host = harness();
  const input = params();
  const start = () => host.jobs.start(input, "owner", unwatched);
  expect((await Promise.all([start(), start()])).map((job) => job.status)).toEqual([
    "running",
    "running",
  ]);
  host.runs[0].resolve(result);
  await vi.waitFor(async () => expect((await start()).status).toBe("done"));
  expect(host.run).toHaveBeenCalledOnce();
});

it("shows a result as done only once it is saved, and a cancel cannot discard it by then", async () => {
  const host = harness();
  let release = () => {};
  const write = host.store.saveResult.bind(host.store);
  const save = vi.spyOn(host.store, "saveResult").mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => (release = resolve));
    await write(...args);
  });
  const input = params();
  await host.jobs.start(input, "owner", unwatched);
  host.runs[0].resolve(result);
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(await host.status(input.jobId)).toBe("running");
  expect(await host.jobs.cancel(input.jobId, "owner")).toEqual({ status: "running" });
  release();
  await vi.waitFor(async () => expect(await host.status(input.jobId)).toBe("done"));
  expect(await host.jobs.result(input.jobId, "owner")).toEqual(result);
});

it("keeps a finished result and its image through a Host restart", async () => {
  const host = harness();
  const drawn = join(root, "background-1.png");
  await writeFile(drawn, "image");
  const input = await finished(host, params({ kind: "image" }), {
    design: { kind: "image", name: "Background", path: drawn },
  });
  await saved(input.jobId, "done");

  const restarted = harness();
  expect((await restarted.jobs.start(input, "owner", unwatched)).status).toBe("done");
  expect(restarted.run).not.toHaveBeenCalled();
  const { design } = await restarted.jobs.result(input.jobId, "owner");
  expect(await readFile(design!.path!, "utf8")).toBe("image");
  expect((await restarted.jobs.list("other")).jobs).toEqual([]);
  // The time of the first read is kept too.
  await vi.waitFor(async () =>
    expect((await saved(input.jobId, "done")).readAt).toEqual(expect.any(Number)),
  );
});

it("shows a job as interrupted after a Host restart and never starts it again", async () => {
  const input = params();
  await harness().jobs.start(input, "owner", unwatched);

  const restarted = harness();
  expect((await restarted.jobs.list("owner")).jobs).toMatchObject([
    { jobId: input.jobId, status: "failed", interrupted: true },
  ]);
  expect(await restarted.jobs.start(input, "owner", unwatched)).toMatchObject({
    interrupted: true,
  });
  expect(restarted.run).not.toHaveBeenCalled();
  // It stays until the owner dismisses it, so they always learn about it.
  restarted.advance(90 * 24 * 60 * 60_000);
  expect(await restarted.status(input.jobId)).toBe("failed");
  expect(await restarted.jobs.dismiss(input.jobId, "owner")).toEqual({ dismissed: true });
  expect((await harness().jobs.list("owner")).jobs).toEqual([]);
});

it("recovers a result that was saved just before the Host stopped", async () => {
  const host = harness();
  const input = params();
  await host.jobs.start(input, "owner", unwatched);
  const [{ key }] = await host.store.load();
  await host.store.saveResult(key, result);
  const restarted = harness();
  expect(await restarted.status(input.jobId)).toBe("done");
  expect(await restarted.jobs.result(input.jobId, "owner")).toEqual(result);
});

it("counts a Host stop as an interruption and lost access as a cancel", async () => {
  const host = harness();
  for (const [reason, expected] of [
    ["closing", { status: "failed", interrupted: true }],
    ["revoked", { status: "cancelled" }],
  ] as const) {
    const release = vi.fn();
    let end: (reason: AppearanceJobEnd) => void = () => {};
    const input = params();
    await host.jobs.start(input, "owner", (stop) => {
      end = stop;
      return release;
    });
    end(reason);
    const run = host.runs.at(-1)!;
    expect(run.signal.aborted).toBe(true);
    expect(release).not.toHaveBeenCalled();
    run.reject(new Error("aborted"));
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect((await host.jobs.list("owner")).jobs[0]).toMatchObject(expected);
  }
});

it("reports a damaged record or result as its own failure and keeps the others", async () => {
  const host = harness();
  const [intact, badRecord, badResult] = [
    await finished(host),
    await finished(host),
    await finished(host),
  ];
  for (const { jobId } of [intact, badRecord, badResult]) await saved(jobId, "done");
  const names = await readdir(directory);
  const file = (jobId: string, end: string) =>
    join(
      directory,
      names.find((name) => name.includes(jobId) && name.endsWith(end))!,
    );
  await writeFile(file(badRecord.jobId, "scene.json"), "{");
  await writeFile(file(badResult.jobId, "result.json"), '{"design":{"kind":"scene"}}');

  const restarted = harness();
  expect(await restarted.status(badRecord.jobId)).toBe("failed");
  expect(await restarted.status(intact.jobId)).toBe("done");
  await expect(restarted.jobs.result(badResult.jobId, "owner")).rejects.toThrow("damaged");
  expect(await restarted.status(badResult.jobId)).toBe("failed");
  expect(await restarted.jobs.result(intact.jobId, "owner")).toEqual(result);
  // A damaged id never starts again, and its files stay until the owner dismisses it.
  expect((await restarted.jobs.start(badRecord, "owner", unwatched)).status).toBe("failed");
  expect(restarted.run).not.toHaveBeenCalled();
  expect(await readFile(file(badRecord.jobId, "scene.json"), "utf8")).toBe("{");
  await restarted.jobs.dismiss(badRecord.jobId, "owner");
  expect((await readdir(directory)).some((name) => name.includes(badRecord.jobId))).toBe(false);
});

it("starts nothing while the saved jobs cannot be read, and tries again", async () => {
  const host = harness();
  vi.spyOn(host.store, "load").mockRejectedValueOnce(new Error("no access"));
  const input = params();
  await expect(host.jobs.start(input, "owner", unwatched)).rejects.toThrow("no access");
  expect(host.run).not.toHaveBeenCalled();
  expect((await host.jobs.start(input, "owner", unwatched)).status).toBe("running");
});

it("still serves a result it could not save and says that a restart would lose it", async () => {
  const host = harness();
  vi.spyOn(host.store, "saveResult").mockRejectedValueOnce(new Error("disk full"));
  const input = await finished(host);
  expect((await host.jobs.list("owner")).jobs[0].error).toContain("could not save");
  expect(await host.jobs.result(input.jobId, "owner")).toEqual(result);
  // The record never claims a result that is not on disk.
  expect((await harness().jobs.list("owner")).jobs[0]).toMatchObject({ interrupted: true });
});

it("shows the provider's own reason when a generation fails", async () => {
  const host = harness();
  await host.jobs.start(params(), "owner", unwatched);
  host.runs[0].reject(new Error("Not signed in."));
  await vi.waitFor(async () =>
    expect((await host.jobs.list("owner")).jobs[0]).toMatchObject({
      status: "failed",
      error: "Not signed in.",
    }),
  );
});

it("cancels only the owner's job and ignores a result that arrives later", async () => {
  const host = harness();
  const input = params();
  await host.jobs.start(input, "owner", unwatched);
  expect(await host.jobs.cancel(input.jobId, "other")).toEqual({ status: null });
  expect(host.runs[0].signal.aborted).toBe(false);
  expect(await host.jobs.cancel(input.jobId, "owner")).toEqual({ status: "cancelled" });
  expect(host.runs[0].signal.aborted).toBe(true);
  host.runs[0].resolve(result);
  await saved(input.jobId, "cancelled");
  expect(await host.status(input.jobId)).toBe("cancelled");
  await expect(host.jobs.result(input.jobId, "owner")).rejects.toThrow("no longer available");
});

it("keeps a finished job finished when the cancel arrives too late", async () => {
  const host = harness();
  const input = await finished(host);
  expect(await host.jobs.cancel(input.jobId, "owner")).toEqual({ status: "done" });
  expect(await host.jobs.result(input.jobId, "owner")).toEqual(result);
});

it("does not spend anything when the cancel arrives before the start or while it is saved", async () => {
  const host = harness();
  const early = params();
  await host.jobs.cancel(early.jobId, "owner");
  expect((await host.jobs.start(early, "owner", unwatched)).status).toBe("cancelled");

  const during = params();
  const started = host.jobs.start(during, "owner", unwatched);
  await host.jobs.cancel(during.jobId, "owner");
  expect((await started).status).toBe("cancelled");
  expect(host.run).not.toHaveBeenCalled();
});

it("counts a cancelled run until its provider work stops", async () => {
  const host = harness();
  const inputs = Array.from({ length: 4 }, () => params());
  for (const input of inputs) await host.jobs.start(input, "owner", unwatched);
  await host.jobs.cancel(inputs[0].jobId, "owner");
  expect(await host.jobs.dismiss(inputs[0].jobId, "owner")).toEqual({ dismissed: false });
  await expect(host.jobs.start(params(), "owner", unwatched)).rejects.toThrow(
    "Too many generations",
  );
  expect((await host.jobs.start(params(), "other", unwatched)).status).toBe("running");
  host.runs[0].reject(new Error("aborted"));
  await vi.waitFor(async () =>
    expect((await host.jobs.start(params(), "owner", unwatched)).status).toBe("running"),
  );
});

it("keeps a result until it is dismissed, however often it was read", async () => {
  const host = harness();
  const first = await finished(host);
  const second = await finished(host);
  expect((await host.jobs.list("owner")).jobs.map((job) => job.jobId)).toEqual([
    second.jobId,
    first.jobId,
  ]);
  await expect(host.jobs.result(first.jobId, "other")).rejects.toThrow("no longer available");
  expect(await host.jobs.dismiss(first.jobId, "other")).toEqual({ dismissed: true });
  await host.jobs.result(first.jobId, "owner");
  host.advance(90 * 24 * 60 * 60_000);
  expect((await host.jobs.list("owner")).jobs).toHaveLength(2);
  expect(await host.jobs.dismiss(first.jobId, "owner")).toEqual({ dismissed: true });
  expect((await host.jobs.list("owner")).jobs).toHaveLength(1);
  expect((await readdir(directory)).some((name) => name.includes(first.jobId))).toBe(false);
});

it("keeps a job when its record cannot be removed, so the dismiss can be repeated", async () => {
  const host = harness();
  const input = await finished(host);
  vi.spyOn(host.store, "remove").mockRejectedValueOnce(new Error("file in use"));
  await expect(host.jobs.dismiss(input.jobId, "owner")).rejects.toThrow("file in use");
  expect(await host.status(input.jobId)).toBe("done");
  expect(await host.jobs.dismiss(input.jobId, "owner")).toEqual({ dismissed: true });
  expect(await host.status(input.jobId)).toBeUndefined();
});

it("drops old failures with their files, but refuses new work instead of dropping a result", async () => {
  const host = harness();
  for (let index = 0; index < 14; index++) {
    await host.jobs.start(params(), "owner", unwatched);
    host.runs.at(-1)!.reject(new Error("failed"));
    await vi.waitFor(async () =>
      expect((await host.jobs.list("owner")).jobs[0].status).toBe("failed"),
    );
  }
  expect((await host.jobs.list("owner")).jobs).toHaveLength(12);
  await vi.waitFor(async () => expect(await records()).toHaveLength(12));
  host.advance(24 * 60 * 60_000);
  expect((await host.jobs.list("owner")).jobs).toEqual([]);
  await vi.waitFor(async () => expect(await records()).toHaveLength(0));

  const inputs = [];
  for (let index = 0; index < 48; index++) inputs.push(await finished(host));
  const calls = host.run.mock.calls.length;
  for (const input of inputs) await host.jobs.result(input.jobId, "owner");
  await expect(host.jobs.start(params(), "owner", unwatched)).rejects.toThrow(
    "Save or dismiss some",
  );
  expect(host.run).toHaveBeenCalledTimes(calls);
  expect((await host.jobs.list("owner")).jobs).toHaveLength(48);
  // Repeating a known start is still answered, and another device has its own limit.
  expect((await host.jobs.start(inputs[0], "owner", unwatched)).status).toBe("done");
  expect((await host.jobs.start(params(), "other", unwatched)).status).toBe("running");
  await host.jobs.dismiss(inputs[0].jobId, "owner");
  expect((await host.jobs.start(params(), "owner", unwatched)).status).toBe("running");
}, 60_000);

it("rejects a prompt that is too long for its kind before any provider work", async () => {
  const host = harness();
  const prompt = "x".repeat(601);
  const start = (kind: AppearanceJobStart["kind"]) =>
    host.jobs.start(params({ kind, prompt }), "owner", unwatched);
  await expect(start("image")).rejects.toThrow("at most 600");
  await expect(start("themes")).rejects.toThrow("at most 500");
  expect((await start("scene")).status).toBe("running");
  expect(host.run).toHaveBeenCalledOnce();
});
