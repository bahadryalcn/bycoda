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
import { imagesInUse } from "./images-in-use";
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
/** A 2x1 PNG header is enough for the Host's image check. */
const PNG = Buffer.alloc(32);
Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(PNG);
PNG.write("IHDR", 12);
PNG.writeUInt32BE(2, 16);
PNG.writeUInt32BE(1, 20);
const DAY = 24 * 60 * 60_000;

let root: string;
let directory: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "appearance-jobs-"));
  directory = join(root, "jobs");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  imagesInUse.clear();
  // A record may still be on its way to disk.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

function harness(
  store = new AppearanceJobStore(directory),
  reachable?: () => Promise<readonly string[]>,
  startAt = 1_000,
) {
  let now = startAt;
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
  const jobs = new AppearanceJobs(store, run, () => now, reachable);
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
    timeout: 5_000,
  });
  return input;
}
const records = async () =>
  (await readdir(directory)).filter(
    (name) => name.endsWith(".json") && !name.endsWith(".result.json"),
  );
/** A drawn image in the temporary folder, as the provider work leaves it. */
async function drawn(name = "background-1.png") {
  const path = join(root, name);
  await writeFile(path, PNG);
  return { path, result: { design: { kind: "image" as const, name: "Background", path } } };
}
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
  const input = await finished(host, params({ kind: "image" }), (await drawn()).result);
  await saved(input.jobId, "done");

  const restarted = harness();
  expect((await restarted.jobs.start(input, "owner", unwatched)).status).toBe("done");
  expect(restarted.run).not.toHaveBeenCalled();
  const { design } = await restarted.jobs.result(input.jobId, "owner");
  expect(await readFile(design!.path!)).toEqual(PNG);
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

it("recovers a paid image when the Host stopped right after writing it", async () => {
  const host = harness();
  const input = params({ kind: "image" });
  await host.jobs.start(input, "owner", unwatched);
  const [{ key }] = await host.store.load();
  const image = join(directory, `${key.owner}.${input.jobId}.image.png`);
  await writeFile(image, PNG);
  const restarted = harness();
  expect(await restarted.status(input.jobId)).toBe("done");
  expect((await restarted.jobs.result(input.jobId, "owner")).design?.path).toBe(image);
});

it("never shows a damaged image as done, and remembers the failure", async () => {
  const host = harness();
  const listed = async (jobs: AppearanceJobs, jobId: string) =>
    (await jobs.list("owner")).jobs.find((job) => job.jobId === jobId);
  const input = await finished(host, params({ kind: "image" }), (await drawn()).result);
  const other = await finished(host, params({ kind: "image" }), (await drawn()).result);
  await saved(input.jobId, "done");
  await saved(other.jobId, "done");
  const image = (await readdir(directory)).find((name) =>
    name.endsWith(`${input.jobId}.image.png`),
  )!;
  await writeFile(join(directory, image), "");

  // Found when the Host loads its jobs, before anyone opens the image.
  const restarted = harness();
  expect(await listed(restarted.jobs, input.jobId)).toMatchObject({
    status: "failed",
    damaged: true,
    error: expect.stringContaining("can cost money again"),
  });
  expect(await restarted.status(other.jobId)).toBe("done");
  await saved(input.jobId, "failed");
  expect(await listed(harness().jobs, input.jobId)).toMatchObject({ damaged: true });
  // The same id never starts again, and the job stays until it is dismissed.
  expect((await restarted.jobs.start(input, "owner", unwatched)).status).toBe("failed");
  expect(restarted.run).not.toHaveBeenCalled();
  restarted.advance(90 * DAY);
  expect(await restarted.status(input.jobId)).toBe("failed");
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

it("opens a saved theme that includes chat settings", async () => {
  const host = harness();
  const themes = {
    suggestions: [
      { name: "Lake", hue: 210, saturation: 10, accent: "#5577aa", chat: { layout: "chat" } },
    ],
  };
  const input = await finished(host, params({ kind: "themes" }), themes);
  await saved(input.jobId, "done");

  const restarted = harness();
  await expect(restarted.jobs.result(input.jobId, "owner")).resolves.toEqual(themes);
  expect(restarted.run).not.toHaveBeenCalled();
});

it("restores a usable theme previously marked damaged without starting a new generation", async () => {
  const host = harness();
  const themes = {
    suggestions: [
      { name: "Lake", hue: 210, saturation: 10, accent: "#5577aa", chat: { layout: "chat" } },
    ],
  };
  const damaged = await finished(host, params({ kind: "themes" }), themes);
  const incomplete = await finished(host, params({ kind: "themes" }), { suggestions: [] });
  for (const input of [damaged, incomplete]) {
    const record = await saved(input.jobId, "done");
    const filename = (await records()).find((name) => name.includes(input.jobId))!;
    await writeFile(
      join(directory, filename),
      JSON.stringify({
        ...record,
        job: { ...record.job, status: "failed", damaged: true, error: "Damaged" },
      }),
    );
  }

  const restarted = harness();
  await expect(restarted.jobs.result(damaged.jobId, "owner")).resolves.toEqual(themes);
  const { jobs } = await restarted.jobs.list("owner");
  expect(jobs.find((job) => job.jobId === damaged.jobId)).toMatchObject({
    status: "done",
    damaged: undefined,
    error: undefined,
  });
  await expect(restarted.jobs.result(incomplete.jobId, "owner")).rejects.toThrow(
    "no longer available",
  );
  expect(await restarted.status(incomplete.jobId)).toBe("failed");
  await vi.waitFor(async () => {
    expect(await saved(damaged.jobId, "done")).toMatchObject({ finishedAt: 1_000, readAt: 1_000 });
  });
  expect(restarted.run).not.toHaveBeenCalled();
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

it("saves an unsaved result later, clears the warning and keeps it through a restart", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const host = harness();
  const { path, result: image } = await drawn();
  const save = vi
    .spyOn(host.store, "saveResult")
    .mockRejectedValueOnce(new Error("disk full"))
    .mockRejectedValueOnce(new Error("disk full"));
  const input = params({ kind: "image" });
  const release = vi.fn();
  await host.jobs.start(input, "owner", () => release);
  host.runs[0].resolve(image);
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  await vi.waitFor(async () =>
    expect((await host.jobs.list("owner")).jobs[0].error).toContain("could not save"),
  );
  // No new image may prune the only copy, and a Host stop has to end the retries.
  expect([...imagesInUse]).toEqual([path]);
  expect(release).not.toHaveBeenCalled();
  // Listing, which the app does often, never tries again by itself.
  for (let read = 0; read < 20; read++) await host.jobs.list("owner");
  expect(save).toHaveBeenCalledOnce();

  await vi.advanceTimersByTimeAsync(5_000);
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect((await host.jobs.list("owner")).jobs[0].error).toContain("could not save");
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(async () => {
    const [job] = (await host.jobs.list("owner")).jobs;
    expect(job).toMatchObject({ status: "done" });
    expect(job.error).toBeUndefined();
  });
  expect(save).toHaveBeenCalledTimes(3);
  expect(imagesInUse.size).toBe(0);
  expect(release).toHaveBeenCalledOnce();
  // The app may be copying the drawn image right now.
  expect(await readFile(path)).toEqual(PNG);

  await saved(input.jobId, "done");
  const restarted = harness();
  const { design } = await restarted.jobs.result(input.jobId, "owner");
  expect(await readFile(design!.path!)).toEqual(PNG);
});

it("tries again a limited number of times, and once more when the owner opens the result", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const host = harness();
  const save = vi.spyOn(host.store, "saveResult").mockRejectedValue(new Error("disk full"));
  const input = await finished(host);
  await vi.advanceTimersByTimeAsync(7 * DAY);
  expect(save).toHaveBeenCalledTimes(10);
  save.mockRestore();
  expect(await host.jobs.result(input.jobId, "owner")).toEqual(result);
  await vi.waitFor(async () =>
    expect((await host.jobs.list("owner")).jobs[0].error).toBeUndefined(),
  );
  expect(await harness().jobs.result(input.jobId, "owner")).toEqual(result);
});

it("does not bring back a job that is dismissed while its result is saved again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const host = harness();
  const { result: image } = await drawn();
  const write = host.store.saveResult.bind(host.store);
  let release = () => {};
  const save = vi
    .spyOn(host.store, "saveResult")
    .mockRejectedValueOnce(new Error("disk full"))
    .mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      await write(...args);
    });
  const input = await finished(host, params({ kind: "image" }), image);
  await vi.advanceTimersByTimeAsync(5_000);
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  const dismissed = host.jobs.dismiss(input.jobId, "owner");
  release();
  expect(await dismissed).toEqual({ dismissed: true });
  await vi.advanceTimersByTimeAsync(7 * DAY);
  expect(save).toHaveBeenCalledTimes(2);
  expect(await readdir(directory)).toEqual([]);
  expect(imagesInUse.size).toBe(0);
  expect((await harness().jobs.list("owner")).jobs).toEqual([]);
});

it("stops trying to save when the job is dismissed or the Host stops", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const host = harness();
  const save = vi.spyOn(host.store, "saveResult").mockRejectedValue(new Error("disk full"));
  const release = vi.fn();
  let end: (reason: AppearanceJobEnd) => void = () => {};
  const stopped = params();
  await host.jobs.start(stopped, "owner", (stop) => {
    end = stop;
    return release;
  });
  host.runs[0].resolve(result);
  await vi.waitFor(async () => expect(await host.status(stopped.jobId)).toBe("done"));
  const dismissed = await finished(host);
  expect(save).toHaveBeenCalledTimes(2);
  // Losing access stops paid work, but a result that is already paid for is still saved.
  end("revoked");
  expect(release).not.toHaveBeenCalled();
  end("closing");
  expect(release).toHaveBeenCalledOnce();
  await host.jobs.dismiss(dismissed.jobId, "owner");
  await vi.advanceTimersByTimeAsync(7 * DAY);
  await host.jobs.result(stopped.jobId, "owner");
  expect(save).toHaveBeenCalledTimes(2);
});

it("fails an unsaved image job when its only image is damaged", async () => {
  const host = harness();
  const { path, result: image } = await drawn();
  vi.spyOn(host.store, "saveResult").mockRejectedValue(new Error("disk full"));
  const input = await finished(host, params({ kind: "image" }), image);
  await writeFile(path, "");
  await expect(host.jobs.result(input.jobId, "owner")).rejects.toThrow("can cost money again");
  expect((await host.jobs.list("owner")).jobs[0]).toMatchObject({
    status: "failed",
    damaged: true,
  });
  expect(imagesInUse.size).toBe(0);
});

it("gives a replaced device its earlier jobs, and no other device", async () => {
  const host = harness();
  const input = await finished(host);
  const replaced = ["new", "owner"];
  expect((await host.jobs.list(replaced)).jobs).toMatchObject([{ jobId: input.jobId }]);
  expect(await host.jobs.result(input.jobId, replaced)).toEqual(result);
  // A start repeated with the new credential finds the job instead of paying again.
  expect((await host.jobs.start(input, replaced, unwatched)).status).toBe("done");
  expect(host.run).toHaveBeenCalledOnce();
  for (const other of ["new", "other", ["other", "another"]]) {
    expect((await host.jobs.list(other)).jobs).toEqual([]);
    await expect(host.jobs.result(input.jobId, other)).rejects.toThrow("no longer available");
  }
  expect(await host.jobs.dismiss(input.jobId, replaced)).toEqual({ dismissed: true });
  expect((await host.jobs.list("owner")).jobs).toEqual([]);
});

it("deletes a removed device's jobs 30 days after the Host first noticed, and no others", async () => {
  const host = harness();
  const kept = await finished(host);
  const removed = params();
  await host.jobs.start(removed, "removed", unwatched);
  host.runs.at(-1)!.resolve(result);
  await saved(kept.jobId, "done");
  await saved(removed.jobId, "done");

  const reachable = vi.fn(async () => ["owner"]);
  const first = harness(undefined, reachable, DAY);
  await first.jobs.list("owner");
  await vi.waitFor(async () =>
    expect(Object.values(await first.store.readUnreachable())).toEqual([DAY]),
  );
  // The time survives a restart, and it starts only when the Host notices.
  const second = harness(undefined, reachable, 30 * DAY);
  await second.jobs.list("owner");
  await vi.waitFor(() => expect(reachable).toHaveBeenCalledTimes(2));
  expect(await second.status(removed.jobId, "removed")).toBe("done");

  // A check that fails deletes nothing.
  reachable.mockRejectedValueOnce(new Error("database busy"));
  const third = harness(undefined, reachable, 40 * DAY);
  await third.jobs.list("owner");
  await vi.waitFor(() => expect(reachable).toHaveBeenCalledTimes(3));
  expect(await third.status(removed.jobId, "removed")).toBe("done");
  third.advance(60 * 60_000);
  await third.jobs.list("owner");
  await vi.waitFor(async () =>
    expect((await readdir(directory)).some((name) => name.includes(removed.jobId))).toBe(false),
  );
  expect(await third.status(kept.jobId)).toBe("done");
});

it("starts the 30 days again when a device came back in between", async () => {
  const host = harness();
  const input = await finished(host);
  await saved(input.jobId, "done");
  const times = async (at: number, owners: string[], expected: number[]) => {
    const next = harness(undefined, async () => owners, at);
    await next.jobs.list("any");
    await vi.waitFor(async () =>
      expect(Object.values(await next.store.readUnreachable())).toEqual(expected),
    );
    return next;
  };
  await times(DAY, [], [DAY]);
  await times(20 * DAY, ["owner"], []);
  const last = await times(40 * DAY, [], [40 * DAY]);
  expect(await last.status(input.jobId)).toBe("done");
});

it("refuses new work when all devices together reach the Host's limit", async () => {
  const store = new AppearanceJobStore(directory);
  const stored = Array.from({ length: 192 }, (_, index) => {
    const { jobId } = params();
    const owner = (index % 5).toString().repeat(64);
    return {
      key: { owner, jobId, kind: "scene" as const },
      record: {
        owner,
        job: {
          jobId,
          kind: "scene" as const,
          name: "Lake",
          prompt: "A lake",
          status: "done" as const,
          startedAt: index,
        },
        finishedAt: index,
      },
    };
  });
  vi.spyOn(store, "load").mockResolvedValue(stored);
  const remove = vi.spyOn(store, "remove");
  const host = harness(store);
  await expect(host.jobs.start(params(), "owner", unwatched)).rejects.toThrow("from all devices");
  expect(host.run).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("waits until a pruned job is deleted before its id can start again", async () => {
  const host = harness();
  const input = params();
  await host.jobs.start(input, "owner", unwatched);
  host.runs[0].reject(new Error("failed"));
  await saved(input.jobId, "failed");
  const remove = host.store.remove.bind(host.store);
  let release = () => {};
  const removal = vi.spyOn(host.store, "remove").mockImplementationOnce(async (key) => {
    await new Promise<void>((resolve) => (release = resolve));
    await remove(key);
  });
  host.advance(DAY);
  const again = host.jobs.start(input, "owner", unwatched);
  await vi.waitFor(() => expect(removal).toHaveBeenCalledOnce());
  expect(host.run).toHaveBeenCalledOnce();
  release();
  expect((await again).status).toBe("running");
  // The late removal has not taken the new record with it.
  expect((await harness().jobs.list("owner")).jobs).toMatchObject([
    { jobId: input.jobId, interrupted: true },
  ]);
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
    "Dismiss some in Generate with AI",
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
