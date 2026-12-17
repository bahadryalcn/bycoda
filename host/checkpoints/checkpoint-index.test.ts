import { expect, it, vi } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fsCounters = vi.hoisted(() => ({
  manifestStats: 0,
  reset() {
    this.manifestStats = 0;
  },
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    stat: (async (...args: Parameters<typeof original.stat>) => {
      const target = String(args[0]);
      if (target.endsWith("manifest.json")) fsCounters.manifestStats++;
      return original.stat(...args);
    }) as typeof original.stat,
  };
});

const { mkdtemp, mkdir, rm, stat, utimes, rename, writeFile } = await import("node:fs/promises");
const { HostCheckpoints } = await import("./checkpoints");
const manifestIndex = await import("./manifest-index");

it("shares an in-flight archive validation and still detects a later legacy writer", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-checkpoint-index-"));
  const folder = join(root, "legacy");
  await mkdir(folder);
  const manifest = join(folder, "manifest.json");
  await writeFile(manifest, JSON.stringify({ cwd: "/repo", head: null, shared: false, files: {} }));
  const checkpoints = new HostCheckpoints(root);
  const target = checkpoints as unknown as {
    refreshActiveIndex: () => Promise<void>;
    load: (id: string) => Promise<unknown>;
    legacyActive: Map<string, string>;
  };
  const original = target.load.bind(checkpoints);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const spy = vi.spyOn(target, "load").mockImplementation(async (id) => {
    await held;
    return original(id);
  });
  const first = target.refreshActiveIndex();
  try {
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    const second = target.refreshActiveIndex();
    release();
    await Promise.all([first, second]);
    expect(spy).toHaveBeenCalledTimes(1);
    await writeFile(
      manifest,
      JSON.stringify({ cwd: "/repo", head: null, shared: false, files: {}, active: { dirty: {} } }),
    );
    await target.refreshActiveIndex();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(target.legacyActive.get("legacy")).toBe("/repo");
  } finally {
    release();
    await first;
    spy.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it("parses large manifests off the main thread, detects active turns and rejects corrupt JSON", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-checkpoint-stream-"));
  const folder = join(root, "huge");
  await mkdir(folder);
  const manifest = join(folder, "manifest.json");
  const bigBase64 = Buffer.alloc(256 * 1024, 0x61).toString("base64");
  const basePayload = {
    cwd: "/repo/large",
    head: null,
    shared: false,
    files: {
      "big.txt": {
        before: null,
        after: { oid: "a".repeat(40), mode: "100644" },
        exact: true,
        rawAfter: bigBase64,
      },
    },
  };
  await writeFile(
    manifest,
    JSON.stringify({ ...basePayload, active: { id: "t1", tree: "", dirty: {} } }),
  );
  const checkpoints = new HostCheckpoints(root);
  const target = checkpoints as unknown as {
    refreshActiveIndex: () => Promise<void>;
    load: (id: string) => Promise<unknown>;
    save: (id: string, record: unknown) => Promise<void>;
    legacyActive: Map<string, string>;
  };
  const loadSpy = vi.spyOn(target, "load");
  try {
    await target.refreshActiveIndex();
    expect(loadSpy).not.toHaveBeenCalled();
    expect(target.legacyActive.get("huge")).toBe("/repo/large");

    // Saving through HostCheckpoints invalidates the old active result.
    await target.save("huge", { ...basePayload });
    await target.refreshActiveIndex();
    expect(loadSpy).not.toHaveBeenCalled();
    expect(target.legacyActive.has("huge")).toBe(false);

    // Corrupt large manifest still fails closed.
    await writeFile(manifest, JSON.stringify(basePayload).slice(0, -10) + "BROKEN");
    await expect(target.refreshActiveIndex()).rejects.toThrow();
  } finally {
    loadSpy.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it("persists an incremental active index across cold restarts while catching offline edits and corrupt cache", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-checkpoint-persist-"));
  try {
    const bigBase64 = Buffer.alloc(300 * 1024, 0x62).toString("base64");
    const smallPayload = { cwd: "/repo/small", head: null, shared: false, files: {} };
    const largePayload = {
      cwd: "/repo/large",
      head: null,
      shared: false,
      files: {
        "big.bin": {
          before: null,
          after: { oid: "b".repeat(40), mode: "100644" },
          exact: true,
          rawAfter: bigBase64,
        },
      },
    };
    await mkdir(join(root, "small-1"));
    await writeFile(join(root, "small-1", "manifest.json"), JSON.stringify(smallPayload));
    await mkdir(join(root, "large-1"));
    await writeFile(join(root, "large-1", "manifest.json"), JSON.stringify(largePayload));

    const first = new HostCheckpoints(root) as unknown as {
      refreshActiveIndex: () => Promise<void>;
      legacyActive: Map<string, string>;
    };
    await first.refreshActiveIndex();
    expect(first.legacyActive.size).toBe(0);

    // Cold restart with unchanged manifests must reuse the persisted index without reopening manifests.
    const second = new HostCheckpoints(root) as unknown as {
      refreshActiveIndex: () => Promise<void>;
      load: (id: string) => Promise<unknown>;
      legacyActive: Map<string, string>;
    };
    const loadSpy = vi.spyOn(second, "load");
    const largeSpy = vi.spyOn(manifestIndex, "activeManifestDirectories");
    try {
      await second.refreshActiveIndex();
      expect(loadSpy).not.toHaveBeenCalled();
      expect(largeSpy.mock.calls.flatMap(([paths]) => paths)).toEqual([]);
      expect(second.legacyActive.size).toBe(0);
    } finally {
      loadSpy.mockRestore();
      largeSpy.mockRestore();
    }

    // Offline replacement with identical size and preserved mtime must still be detected on restart.
    const smallPath = join(root, "small-1", "manifest.json");
    const paddedInactive = JSON.stringify(smallPayload).padEnd(512);
    await writeFile(smallPath, paddedInactive);
    const warmup = new HostCheckpoints(root) as unknown as {
      refreshActiveIndex: () => Promise<void>;
    };
    await warmup.refreshActiveIndex();
    const beforeMeta = await stat(smallPath);
    const replacement = join(root, "small-1", "replace.tmp");
    await writeFile(
      replacement,
      JSON.stringify({
        ...smallPayload,
        active: { id: "offline-turn", tree: "", dirty: {} },
      }).padEnd(512),
    );
    await utimes(replacement, beforeMeta.atime, beforeMeta.mtime);
    await rename(replacement, smallPath);

    const third = new HostCheckpoints(root) as unknown as {
      refreshActiveIndex: () => Promise<void>;
      legacyActive: Map<string, string>;
    };
    await third.refreshActiveIndex();
    expect(third.legacyActive.get("small-1")).toBe("/repo/small");

    // Corrupt persisted index cache rebuilds safely without failing, while corrupt manifest fails closed.
    await mkdir(join(root, ".active-index"), { recursive: true });
    await writeFile(join(root, ".active-index", "index.json"), "{corrupt-cache");
    const fourth = new HostCheckpoints(root) as unknown as {
      refreshActiveIndex: () => Promise<void>;
      legacyActive: Map<string, string>;
    };
    await fourth.refreshActiveIndex();
    expect(fourth.legacyActive.get("small-1")).toBe("/repo/small");

    await writeFile(smallPath, "broken json");
    const fifth = new HostCheckpoints(root) as unknown as {
      refreshActiveIndex: () => Promise<void>;
    };
    await expect(fifth.refreshActiveIndex()).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("avoids O(N) manifest stats on warm refresh while immediately catching external edits, renames and corrupt JSON", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-checkpoint-warm-"));
  const count = 200;
  try {
    const base = JSON.stringify({ cwd: "/repo", head: null, shared: false, files: {} }).padEnd(256);
    for (let offset = 0; offset < count; offset += 32) {
      await Promise.all(
        Array.from({ length: Math.min(32, count - offset) }, async (_, i) => {
          const dir = join(root, `hist-${offset + i}`);
          await mkdir(dir, { recursive: true });
          await writeFile(join(dir, "manifest.json"), base);
        }),
      );
    }

    const checkpoints = new HostCheckpoints(root) as unknown as {
      refreshActiveIndex: () => Promise<void>;
      legacyActive: Map<string, string>;
    };
    await checkpoints.refreshActiveIndex();

    // Warm no-op calls must not re-stat all historical manifests on Windows.
    fsCounters.reset();
    await checkpoints.refreshActiveIndex();
    await checkpoints.refreshActiveIndex();
    await checkpoints.refreshActiveIndex();
    if (process.platform === "win32") {
      expect(fsCounters.manifestStats).toBe(0);
    }

    // Immediate in-place write activating one peer must be detected on the very next call.
    const peerPath = join(root, "hist-123", "manifest.json");
    fsCounters.reset();
    await writeFile(
      peerPath,
      JSON.stringify({
        cwd: "/repo/peer",
        head: null,
        shared: false,
        files: {},
        active: { id: "t1", tree: "", dirty: {} },
      }),
    );
    await checkpoints.refreshActiveIndex();
    expect(checkpoints.legacyActive.get("hist-123")).toBe("/repo/peer");
    if (process.platform === "win32") {
      expect(fsCounters.manifestStats).toBeLessThan(10);
    }

    // Same-size, same-mtime atomic rename replacing the manifest must be detected immediately.
    const padded = JSON.stringify({
      cwd: "/repo/peer",
      head: null,
      shared: false,
      files: {},
    }).padEnd(512);
    await writeFile(peerPath, padded);
    await checkpoints.refreshActiveIndex();
    expect(checkpoints.legacyActive.has("hist-123")).toBe(false);
    const meta = await stat(peerPath);
    const tmp = join(root, "hist-123", "swap.tmp");
    await writeFile(
      tmp,
      JSON.stringify({
        cwd: "/repo/peer",
        head: null,
        shared: false,
        files: {},
        active: { id: "t2", tree: "", dirty: {} },
      }).padEnd(512),
    );
    await utimes(tmp, meta.atime, meta.mtime);
    fsCounters.reset();
    await rename(tmp, peerPath);
    await checkpoints.refreshActiveIndex();
    expect(checkpoints.legacyActive.get("hist-123")).toBe("/repo/peer");
    if (process.platform === "win32") {
      expect(fsCounters.manifestStats).toBeLessThan(10);
    }

    // Corrupt manifest fails closed repeatedly (must not drop dirty marker after first failure).
    await writeFile(peerPath, "{broken");
    await expect(checkpoints.refreshActiveIndex()).rejects.toThrow();
    await expect(checkpoints.refreshActiveIndex()).rejects.toThrow();

    // Repairing the corrupt manifest restores normal operation immediately.
    await writeFile(peerPath, padded);
    await checkpoints.refreshActiveIndex();
    expect(checkpoints.legacyActive.has("hist-123")).toBe(false);

    // Brand-new session directory created externally is discovered immediately.
    const freshDir = join(root, "brand-new");
    await mkdir(freshDir);
    await writeFile(
      join(freshDir, "manifest.json"),
      JSON.stringify({
        cwd: "/repo/new",
        head: null,
        shared: false,
        files: {},
        active: { id: "t3", tree: "", dirty: {} },
      }),
    );
    fsCounters.reset();
    await checkpoints.refreshActiveIndex();
    expect(checkpoints.legacyActive.get("brand-new")).toBe("/repo/new");
    if (process.platform === "win32") {
      expect(fsCounters.manifestStats).toBeLessThan(10);
    }

    // Deleting a session directory clears legacyActive immediately.
    await rm(freshDir, { recursive: true, force: true });
    await checkpoints.refreshActiveIndex();
    expect(checkpoints.legacyActive.has("brand-new")).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("falls back to full scan after watcher error, skips reparsing own large save, and catches concurrent edits during in-flight refresh", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-checkpoint-fallback-"));
  try {
    await mkdir(join(root, "s1"));
    await mkdir(join(root, "s2"));
    await writeFile(
      join(root, "s1", "manifest.json"),
      JSON.stringify({ cwd: "/repo/1", head: null, shared: false, files: {} }),
    );
    await writeFile(
      join(root, "s2", "manifest.json"),
      JSON.stringify({ cwd: "/repo/2", head: null, shared: false, files: {} }),
    );

    const checkpoints = new HostCheckpoints(root) as unknown as {
      refreshActiveIndex: () => Promise<void>;
      load: (id: string) => Promise<unknown>;
      save: (id: string, record: unknown) => Promise<void>;
      legacyActive: Map<string, string>;
      activeWatcher?: { emit: (event: string, ...args: unknown[]) => void };
    };
    await checkpoints.refreshActiveIndex();

    // Simulate watcher error -> must fail closed to full scan and catch subsequent write.
    checkpoints.activeWatcher?.emit("error", new Error("simulated watcher overflow"));
    await writeFile(
      join(root, "s2", "manifest.json"),
      JSON.stringify({
        cwd: "/repo/2",
        head: null,
        shared: false,
        files: {},
        active: { id: "t-err", tree: "", dirty: {} },
      }),
    );
    await checkpoints.refreshActiveIndex();
    expect(checkpoints.legacyActive.get("s2")).toBe("/repo/2");

    // Saving a large manifest through HostCheckpoints must not trigger redundant streaming re-parse.
    const bigBase64 = Buffer.alloc(300 * 1024, 0x63).toString("base64");
    const largeSpy = vi.spyOn(manifestIndex, "activeManifestDirectories");
    try {
      await checkpoints.save("large-own", {
        cwd: "/repo/own",
        head: null,
        shared: false,
        active: { id: "t-own", tree: "", dirty: {} },
        files: {
          "big.bin": {
            before: null,
            after: { oid: "c".repeat(40), mode: "100644" },
            exact: true,
            rawAfter: bigBase64,
          },
        },
      });
      await checkpoints.refreshActiveIndex();
      expect(largeSpy.mock.calls.flatMap(([paths]) => paths)).toEqual([]);
      expect(checkpoints.legacyActive.get("large-own")).toBe("/repo/own");
    } finally {
      largeSpy.mockRestore();
    }

    // Concurrent external write to s2 while refreshActiveIndex is held on s1 must not be missed.
    const originalLoad = checkpoints.load.bind(checkpoints);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let enteredS1!: () => void;
    const s1Entered = new Promise<void>((resolve) => {
      enteredS1 = resolve;
    });
    const loadSpy = vi.spyOn(checkpoints, "load").mockImplementation(async (id) => {
      if (id === "s1") {
        enteredS1();
        await held;
      }
      return originalLoad(id);
    });
    try {
      await writeFile(
        join(root, "s1", "manifest.json"),
        JSON.stringify({ cwd: "/repo/1", head: null, shared: true, files: {} }),
      );
      const first = checkpoints.refreshActiveIndex();
      await s1Entered;
      const second = checkpoints.refreshActiveIndex();
      // Mutate s2 back to inactive while s1 is still held in flight.
      await writeFile(
        join(root, "s2", "manifest.json"),
        JSON.stringify({ cwd: "/repo/2", head: null, shared: false, files: {} }),
      );
      release();
      await Promise.all([first, second]);
      if (process.platform === "win32") {
        expect(checkpoints.legacyActive.has("s2")).toBe(false);
      } else {
        await checkpoints.refreshActiveIndex();
        expect(checkpoints.legacyActive.has("s2")).toBe(false);
      }
    } finally {
      release();
      loadSpy.mockRestore();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
