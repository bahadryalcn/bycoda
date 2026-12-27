import { execFileAsync as exec } from "../../src/shared/lib/processExecution.node";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LogSink, setDefaultLogSink } from "../diagnostics/logger";
import { HostCheckpoints } from "./checkpoints";
import * as manifestIndex from "./manifest-index";

const roots: string[] = [];
if (process.platform === "win32") vi.setConfig({ testTimeout: 90_000 });

afterEach(async () => {
  setDefaultLogSink(undefined);
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function initRepo(cwd: string) {
  await mkdir(cwd, { recursive: true });
  const git = async (...args: string[]) =>
    String((await exec("git", args, { cwd, encoding: "utf8", windowsHide: true })).stdout);
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", "false");
  await writeFile(join(cwd, "a.txt"), "base\n");
  await git("add", "--", "a.txt");
  await git("commit", "-qm", "base");
  return git;
}

async function fixture(authority?: (sessionId: string, generation?: number) => Promise<void>) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-ckpt-followup-")));
  roots.push(dir);
  const parent = join(dir, "parent");
  const child = join(parent, "child");
  const parentGit = await initRepo(parent);
  const childGit = await initRepo(child);
  const storeRoot = join(dir, "checkpoints");
  const checkpoints = new HostCheckpoints(storeRoot, undefined, authority ?? (async () => {}));
  return { dir, parent, child, parentGit, childGit, storeRoot, checkpoints };
}

describe("checkpoint nested wait, stage timings, token reuse and large-manifest I/O", () => {
  it("shares status reads arriving from separate async root checks until sampling starts", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-status-group-")));
    roots.push(dir);
    const authority = vi.fn(async () => {});
    const checkpoints = new HostCheckpoints(dir, undefined, authority);
    try {
      const first = checkpoints.status("same", dir, 1);
      // Each workspace command completes its own asynchronous path checks.
      await Promise.resolve();
      const second = checkpoints.status("same", dir, 1);
      await Promise.resolve();
      const third = checkpoints.status("same", dir, 1);
      await Promise.all([first, second, third]);
      expect(authority).toHaveBeenCalledTimes(1);
      await checkpoints.status("same", dir, 1);
      expect(authority).toHaveBeenCalledTimes(2);
    } finally {
      checkpoints.close();
    }
  });

  it("keeps status groups ordered across queued writes and authority generations", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-status-order-")));
    roots.push(dir);
    const order: string[] = [];
    const checkpoints = new HostCheckpoints(dir, undefined, async (_, generation) => {
      order.push(String(generation));
      if (generation === 2) throw new Error("revoked");
    });
    try {
      const read = () => checkpoints.status("same", dir, 1);
      const first = read();
      const write = checkpoints["serializeSession"]("same", undefined, async () => {
        order.push("write");
      });
      const second = read();
      const duplicate = read();
      const denied = checkpoints.status("same", dir, 2);
      await Promise.all([
        first,
        write,
        second,
        duplicate,
        expect(denied).rejects.toThrow("revoked"),
      ]);
      expect(order).toEqual(["1", "write", "1", "2"]);
    } finally {
      checkpoints.close();
    }
  });

  it("cancels a same-session read promptly without releasing the preceding operation", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-checkpoint-queue-")));
    roots.push(dir);
    const release = deferred();
    const entered = deferred();
    const authority = vi.fn(async () => {
      entered.resolve();
      await release.promise;
    });
    const checkpoints = new HostCheckpoints(dir, undefined, authority);
    const first = checkpoints.status("same", dir, 1);
    await entered.promise;
    const controller = new AbortController();
    const cancelled = checkpoints.status("same", dir, 1, controller.signal);
    const third = checkpoints.status("same", dir, 1);
    controller.abort(new Error("Caller disconnected"));
    try {
      const result = await Promise.race([
        cancelled.catch((error: unknown) => String(error)),
        new Promise<string>((resolve) => setTimeout(() => resolve("timed out"), 300)),
      ]);
      expect(result).toContain("Caller disconnected");
      expect(authority).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await Promise.all([first, third]);
    }
    expect(authority).toHaveBeenCalledTimes(2);
  });

  it("fails fast on a nested session's settled prior error without waiting for parent queue work", async () => {
    const f = await fixture();
    const manifestDir = join(f.storeRoot, "child-session");
    await mkdir(manifestDir, { recursive: true });
    await writeFile(
      join(manifestDir, "manifest.json"),
      JSON.stringify({
        cwd: f.child,
        head: null,
        shared: false,
        error: "Too many changed files for checkpoint: 3149 files changed in one turn",
        files: {},
      }),
    );

    const entered = deferred();
    const release = deferred();
    const queue = f.checkpoints as unknown as {
      queue<T>(id: string, paths: string[], work: () => Promise<T>): Promise<T>;
    };
    const blocker = queue.queue("parent-session", [f.parent], async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    try {
      const result = await Promise.race([
        f.checkpoints.status("child-session", f.child).then(
          () => "resolved",
          (error: unknown) => String(error),
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve("timed-out"), 400)),
      ]);
      expect(result).toContain("[CHECKPOINT_FAILED]");
      expect(result).toContain("3149");
    } finally {
      release.resolve();
      await blocker;
    }
  });

  it("does not block settled empty or absent nested checkpoints behind a parent write", async () => {
    const f = await fixture();
    await f.checkpoints.begin("empty-child", f.child, "t1");
    await f.checkpoints.finish("empty-child", f.child, "t1");

    const entered = deferred();
    const release = deferred();
    const queue = f.checkpoints as unknown as {
      queue<T>(id: string, paths: string[], work: () => Promise<T>): Promise<T>;
    };
    const blocker = queue.queue("parent-session", [f.parent], async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    try {
      const [emptyStatus, missingStatus] = await Promise.race([
        Promise.all([
          f.checkpoints.status("empty-child", f.child),
          f.checkpoints.status("missing-child", f.child),
        ]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("blocked behind parent")), 400),
        ),
      ]);
      expect(emptyStatus.files).toEqual([]);
      expect(emptyStatus.expectedCheckpoint).toMatch(/^[a-f0-9]{64}$/);
      expect(missingStatus).toEqual({ files: [] });
    } finally {
      release.resolve();
      await blocker;
    }
  });

  it("preserves authorization, ownership and same-session error freshness on the fast path", async () => {
    let floor = 3;
    const f = await fixture(async (_sessionId, generation) => {
      if (generation !== undefined && generation < floor)
        throw new Error("Stale authority generation");
    });
    const manifestDir = join(f.storeRoot, "child-session");
    await mkdir(manifestDir, { recursive: true });
    await writeFile(
      join(manifestDir, "manifest.json"),
      JSON.stringify({
        cwd: f.child,
        head: null,
        shared: false,
        error: "Too many changed files",
        files: {},
      }),
    );

    // Stale authorization must reject before returning or throwing the prior error.
    await expect(f.checkpoints.status("child-session", f.child, 2)).rejects.toThrow(
      "Stale authority generation",
    );

    // Wrong folder must not leak another checkout's error.
    expect(await f.checkpoints.status("child-session", f.parent, 3)).toEqual({ files: [] });

    // Same-session queued begin must serialize ahead of status so error freshness holds.
    const entered = deferred();
    const release = deferred();
    const target = f.checkpoints as unknown as {
      snapshot: (...args: string[]) => Promise<string>;
    };
    const originalSnapshot = target.snapshot.bind(f.checkpoints);
    const spy = vi.spyOn(target, "snapshot").mockImplementation(async (...args) => {
      entered.resolve();
      await release.promise;
      return originalSnapshot(...args);
    });

    const beginTurn = f.checkpoints.begin("child-session", f.child, "t2");
    await entered.promise;
    const pendingStatus = f.checkpoints.status("child-session", f.child, 3);
    let settledEarly = false;
    void pendingStatus.then(
      () => {
        settledEarly = true;
      },
      () => {
        settledEarly = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(settledEarly).toBe(false);

    release.resolve();
    await beginTurn;
    spy.mockRestore();
    await expect(pendingStatus).rejects.toThrow("[CHECKPOINT_RECORDING]");
  });

  it("still waits for overlapping parent writes when a nested session has changed files and logs stage timings", async () => {
    const f = await fixture();
    await f.checkpoints.begin("child-files", f.child, "t1");
    await writeFile(join(f.child, "a.txt"), "edited\n");
    await f.checkpoints.finish("child-files", f.child, "t1");

    const logDir = join(f.dir, "logs");
    const sink = new LogSink({ dir: logDir, minLevel: "info", mirror: false });
    setDefaultLogSink(sink);

    const entered = deferred();
    const release = deferred();
    const queue = f.checkpoints as unknown as {
      queue<T>(id: string, paths: string[], work: () => Promise<T>): Promise<T>;
    };
    const blocker = queue.queue("parent-session", [f.parent], async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    let done = false;
    const statusPromise = f.checkpoints.status("child-files", f.child).finally(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(done).toBe(false);

    release.resolve();
    await blocker;
    const status = await statusPromise;
    expect(status.files.map((file) => file.relative)).toEqual(["a.txt"]);

    await sink.flush();
    sink.close();
    const logText = await readFile(sink.path, "utf8");
    expect(logText).toContain("host.checkpoints");
    expect(logText).toContain("slow checkpoint operation");
    expect(logText).toContain("op=status");
    expect(logText).toContain("rootResolveMs=");
    expect(logText).toContain("overlapQueueMs=");
    expect(logText).toContain("readMs=");
    expect(logText).toContain("computeMs=");
    expect(logText).not.toContain(f.child);
    expect(logText).not.toContain("child-files");
  });

  it("shares checkpointToken across status and parallel fileDiff calls and invalidates on save, external change, authority change and retireResolved", async () => {
    const f = await fixture();
    const names = Array.from({ length: 10 }, (_, i) => `file-${i}.txt`);
    await f.checkpoints.begin("session", f.child, "t1");
    for (const name of names) await writeFile(join(f.child, name), `content-${name}\n`);
    await f.checkpoints.finish("session", f.child, "t1");

    // Warm the record cache once, then attach a serialization counter on the cached record's files map.
    const initial = await f.checkpoints.status("session", f.child, 2);
    expect(initial.files).toHaveLength(names.length);

    const cache = (
      f.checkpoints as unknown as {
        recordCache: Map<string, { record: { files: Record<string, unknown> } }>;
      }
    ).recordCache;
    const cachedRecord = cache.get("session")?.record;
    expect(cachedRecord).toBeDefined();

    let serializations = 0;
    Object.defineProperty(cachedRecord!.files, "toJSON", {
      configurable: true,
      value() {
        serializations++;
        return this;
      },
    });

    // Cached generation 2 across status + 10 fileDiffs (4 in parallel) should do 0 extra serializations.
    const status2 = await f.checkpoints.status("session", f.child, 2);
    expect(status2.expectedCheckpoint).toBe(initial.expectedCheckpoint);
    for (let i = 0; i < names.length; i += 4) {
      const diffs = await Promise.all(
        names.slice(i, i + 4).map((name) => f.checkpoints.fileDiff("session", f.child, name, 2)),
      );
      for (const diff of diffs) expect(diff.expectedCheckpoint).toBe(initial.expectedCheckpoint);
    }
    expect(serializations).toBe(0);

    // A different authority generation computes once and then reuses its own token.
    const status3 = await f.checkpoints.status("session", f.child, 3);
    expect(status3.expectedCheckpoint).not.toBe(initial.expectedCheckpoint);
    const diff3 = await f.checkpoints.fileDiff("session", f.child, names[0], 3);
    expect(diff3.expectedCheckpoint).toBe(status3.expectedCheckpoint);
    expect(serializations).toBe(1);

    // External modification on disk invalidates the cache and produces a fresh token.
    const manifestPath = join(f.storeRoot, "session", "manifest.json");
    const diskRecord = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    diskRecord.settledTurnId = "external-turn";
    await writeFile(manifestPath, JSON.stringify(diskRecord));
    const afterExternal = await f.checkpoints.status("session", f.child, 3);
    expect(afterExternal.expectedCheckpoint).not.toBe(status3.expectedCheckpoint);

    // Undo/keep (change) always verifies freshly against disk and rejects stale tokens.
    await expect(
      f.checkpoints.change("session", f.child, names[0], true, status3.expectedCheckpoint, 3),
    ).rejects.toThrow("checkpoint changed");

    // Committing one file triggers retireResolved in-place mutation; token must be recomputed.
    await f.childGit("add", "--", names[0]);
    await f.childGit("commit", "-qm", "resolve first file");
    const afterRetire = await f.checkpoints.status("session", f.child, 3);
    expect(afterRetire.files.map((file) => file.relative)).not.toContain(names[0]);
    expect(afterRetire.expectedCheckpoint).not.toBe(afterExternal.expectedCheckpoint);
    const freshStore = new HostCheckpoints(f.storeRoot, undefined, async () => {});
    expect((await freshStore.status("session", f.child, 3)).expectedCheckpoint).toBe(
      afterRetire.expectedCheckpoint,
    );
  });

  it("avoids rereading an unchanged large active manifest on repeated status polls", async () => {
    const f = await fixture();
    await writeFile(join(f.child, "dirty.bin"), Buffer.alloc(300 * 1024, 0x61));
    await f.checkpoints.begin("active-large", f.child, "t1");

    const target = f.checkpoints as unknown as { load: (id: string) => Promise<unknown> };
    const loadSpy = vi.spyOn(target, "load");

    await expect(f.checkpoints.status("active-large", f.child)).rejects.toThrow(
      "[CHECKPOINT_RECORDING]",
    );
    await expect(f.checkpoints.status("active-large", f.child)).rejects.toThrow(
      "[CHECKPOINT_RECORDING]",
    );
    await expect(f.checkpoints.status("active-large", f.child)).rejects.toThrow(
      "[CHECKPOINT_RECORDING]",
    );
    expect(loadSpy).not.toHaveBeenCalled();
    // A different process must load the active manifest once before it can reuse its summary.
    const peer = new HostCheckpoints(f.storeRoot, undefined, async () => {});
    try {
      const peerLoad = vi.spyOn(peer as unknown as typeof target, "load");
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(peer.status("active-large", f.child)).rejects.toThrow(
          "[CHECKPOINT_RECORDING]",
        );
      }
      expect(peerLoad).toHaveBeenCalledTimes(1);
    } finally {
      peer.close();
    }

    // Settling the turn immediately invalidates the active summary cache.
    await writeFile(join(f.child, "a.txt"), "changed\n");
    await f.checkpoints.finish("active-large", f.child, "t1");
    const settled = await f.checkpoints.status("active-large", f.child);
    expect(settled.files.map((file) => file.relative)).toEqual(["a.txt"]);
  });

  it("avoids redundant worker re-parse on status right after finishing a large manifest and skips redundant shared saves", async () => {
    const f = await fixture();
    await f.checkpoints.begin("large-session", f.child, "t1");
    await writeFile(join(f.child, "large.txt"), "x".repeat(300 * 1024));
    await f.checkpoints.finish("large-session", f.child, "t1");

    const workerSpy = vi.spyOn(manifestIndex, "activeManifestDirectories");
    const status = await f.checkpoints.status("large-session", f.child);
    expect(status.files.map((file) => file.relative)).toEqual(["large.txt"]);
    const reparsedOwn = workerSpy.mock.calls.some(([paths]) =>
      paths.some((path) => path.includes("large-session")),
    );
    expect(reparsedOwn).toBe(false);
    workerSpy.mockRestore();

    // Overlapping begin must not rewrite an active session's manifest when already shared.
    await f.checkpoints.begin("parent-active", f.parent, "p1");
    await f.checkpoints.begin("child-overlap-1", f.child, "c1");
    const saveTarget = f.checkpoints as unknown as {
      save: (session: string, record: unknown) => Promise<void>;
    };
    const saveSpy = vi.spyOn(saveTarget, "save");
    await f.checkpoints.begin("child-overlap-2", f.child, "c2");
    const parentRewrites = saveSpy.mock.calls.filter(([session]) => session === "parent-active");
    expect(parentRewrites).toHaveLength(0);
    await f.checkpoints.finish("child-overlap-2", f.child, "c2");
    await f.checkpoints.finish("child-overlap-1", f.child, "c1");
    await f.checkpoints.finish("parent-active", f.parent, "p1");
  });

  it("fast-fails fileDiff on settled prior error, aborts queued status waits, and keeps active+error records gated", async () => {
    const f = await fixture();
    const settledErrDir = join(f.storeRoot, "settled-err");
    await mkdir(settledErrDir, { recursive: true });
    await writeFile(
      join(settledErrDir, "manifest.json"),
      JSON.stringify({
        cwd: f.child,
        head: null,
        shared: false,
        error: "Too many changed files",
        files: {},
      }),
    );

    const activeErrDir = join(f.storeRoot, "active-err");
    await mkdir(activeErrDir, { recursive: true });
    await writeFile(
      join(activeErrDir, "manifest.json"),
      JSON.stringify({
        cwd: f.child,
        head: null,
        shared: false,
        error: "Baseline failed",
        active: { id: "t1", tree: "", dirty: {} },
        files: {},
      }),
    );

    await f.checkpoints.begin("child-abort", f.child, "t1");
    await writeFile(join(f.child, "a.txt"), "edited\n");
    await f.checkpoints.finish("child-abort", f.child, "t1");

    const entered = deferred();
    const release = deferred();
    const queue = f.checkpoints as unknown as {
      queue<T>(id: string, paths: string[], work: () => Promise<T>): Promise<T>;
    };
    const blocker = queue.queue("parent-session", [f.parent], async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    try {
      // Settled prior error on fileDiff must not wait behind parent.
      const diffErr = await Promise.race([
        f.checkpoints.fileDiff("settled-err", f.child, "a.txt").then(
          () => "resolved",
          (error: unknown) => String(error),
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve("timed-out"), 400)),
      ]);
      expect(diffErr).toContain("[CHECKPOINT_FAILED]");

      // Active+error record must still wait behind parent's overlapping write.
      let activeErrSettled = false;
      const activeErrPromise = f.checkpoints.status("active-err", f.child).catch((error) => {
        activeErrSettled = true;
        return String(error);
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(activeErrSettled).toBe(false);

      // Aborting a queued status wait rejects immediately without waiting for parent.
      const controller = new AbortController();
      const abortTimer = setTimeout(() => controller.abort(new Error("Caller disconnected")), 40);
      try {
        const abortResult = await Promise.race([
          f.checkpoints.status("child-abort", f.child, undefined, controller.signal).then(
            () => "resolved",
            (error: unknown) => String(error),
          ),
          new Promise<string>((resolve) => setTimeout(() => resolve("timed-out"), 400)),
        ]);
        expect(abortResult).toContain("Caller disconnected");
      } finally {
        clearTimeout(abortTimer);
      }

      release.resolve();
      await blocker;
      expect(await activeErrPromise).toContain("[CHECKPOINT_FAILED]");
    } finally {
      release.resolve();
      await blocker;
    }

    // After aborted wait releases cleanly, a subsequent status succeeds normally.
    expect(
      (await f.checkpoints.status("child-abort", f.child)).files.map((x) => x.relative),
    ).toEqual(["a.txt"]);
  });
});
