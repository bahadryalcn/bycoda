import { expect, it } from "vitest";
import type { FSWatcher } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostCheckpoints } from "./checkpoints";
import { activeIndexPath } from "./manifest-index";

it("rebuilds a syntactically valid index that lost an active root and closes the watcher on shutdown", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-checkpoint-missing-root-"));
  const peer = join(root, "legacy");
  const cwd = join(root, "workspace");
  const create = () =>
    new HostCheckpoints(root) as unknown as {
      activeWatcher?: FSWatcher;
      refreshActiveIndex(): Promise<void>;
      legacyActive: Map<string, string>;
      close(): void;
    };
  const first = create();
  const next = create();
  try {
    await mkdir(peer);
    await writeFile(
      join(peer, "manifest.json"),
      JSON.stringify({ cwd, files: {}, active: { id: "turn", tree: "", dirty: {} } }),
    );
    await first.refreshActiveIndex();
    const file = activeIndexPath(root);
    const index = JSON.parse(await readFile(file, "utf8"));
    delete index.entries.legacy.active;
    await writeFile(file, JSON.stringify(index));
    await next.refreshActiveIndex();
    expect(next.legacyActive.get("legacy")).toBe(cwd);
    next.close();
    expect(next.activeWatcher).toBeUndefined();
    await next.refreshActiveIndex();
    expect(next.activeWatcher).toBeUndefined();
  } finally {
    first.activeWatcher?.close();
    next.activeWatcher?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("verifies overlap before a mutation even when a legacy writer's notification is lost", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-checkpoint-lost-event-"));
  const peer = join(root, "legacy");
  const manifest = join(peer, "manifest.json");
  const cwd = join(root, "workspace");
  const target = new HostCheckpoints(root) as unknown as {
    activeWatcher?: FSWatcher;
    activeCandidates(session: string, cwd: string): Promise<string[]>;
    hasActiveOverlap(session: string, cwd: string): Promise<boolean>;
    refreshActiveIndex(): Promise<void>;
  };
  try {
    await mkdir(peer);
    await mkdir(cwd);
    const payload = { cwd, head: null, shared: false, files: {} };
    await writeFile(manifest, JSON.stringify(payload));
    await target.refreshActiveIndex();
    target.activeWatcher?.removeAllListeners("change");
    await writeFile(
      manifest,
      JSON.stringify({ ...payload, active: { id: "turn", tree: "", dirty: {} } }),
    );
    // A concurrent status read may share the index. It must not authorize a mutation.
    const reading = target.refreshActiveIndex();
    expect(await target.hasActiveOverlap("other", cwd)).toBe(true);
    await reading;
    await writeFile(manifest, "{");
    await expect(target.activeCandidates("other", cwd)).rejects.toThrow();
  } finally {
    target.activeWatcher?.close();
    await rm(root, { recursive: true, force: true });
  }
});
