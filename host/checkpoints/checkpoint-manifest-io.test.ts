import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { HostCheckpoints } from "./checkpoints";

it("does not reread a just-settled manifest but notices a peer replacing it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "checkpoint-io-"));
  const checkpoints = new HostCheckpoints(dir);
  const record = { cwd: dir, head: null, files: {}, shared: false };
  const io = checkpoints as unknown as {
    save(id: string, data: typeof record): Promise<void>;
    load(id: string): Promise<typeof record>;
    loadReadOnly(id: string): Promise<typeof record>;
  };
  try {
    await io.save("one", record);
    const reads = vi.spyOn(io, "load");
    expect(await io.loadReadOnly("one")).toEqual(record);
    expect(reads).not.toHaveBeenCalled();
    await writeFile(join(dir, "one", "manifest.json"), JSON.stringify({ ...record, shared: true }));
    expect((await io.loadReadOnly("one")).shared).toBe(true);
    expect(reads).toHaveBeenCalledTimes(1);
  } finally {
    checkpoints.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("keeps the Host responsive while persisting and hashing large manifests without changing undo tokens", async () => {
  const dir = await mkdtemp(join(tmpdir(), "checkpoint-io-"));
  const checkpoints = new HostCheckpoints(dir);
  const path = join(dir, "one", "manifest.json");
  const files = Object.fromEntries(
    ["__proto__", "1", "foo\\bar", "源\n😀", "a", "b", "c", "d", "e"].map((name) => [
      name,
      {
        before: null,
        after: null,
        exact: true,
        rawAfter: "YQ==".repeat(512 * 1024),
        rawBefore: undefined,
      },
    ]),
  );
  const record = {
    cwd: dir,
    head: null,
    files,
    shared: false,
    active: { id: "t", tree: "tree", dirty: { a: "X".repeat(1048575) + "😀" }, modes: {} },
  };
  const io = checkpoints as unknown as {
    save(id: string, data: typeof record): Promise<void>;
    load(id: string): Promise<typeof record>;
    cachedCheckpointToken(data: typeof record, generation?: number): Promise<string>;
  };
  try {
    await io.save("one", record);
    expect(await readFile(path, "utf8")).toBe(JSON.stringify(record));
    const loaded = await io.load("one");
    expect(JSON.stringify(loaded)).toBe(JSON.stringify(record));
    expect(Object.getPrototypeOf(loaded.files)).toBeNull();
    for (const generation of [undefined, 3]) {
      let tick = false;
      const heartbeat = setImmediate().then(() => {
        tick = true;
      });
      const token = await io.cachedCheckpointToken(loaded, generation);
      expect(tick).toBe(true);
      await heartbeat;
      const input = [
        dir,
        null,
        null,
        files,
        ...(generation === undefined ? [] : [["authorityGeneration", generation]]),
      ];
      expect(token).toBe(createHash("sha256").update(JSON.stringify(input)).digest("hex"));
    }
    await writeFile(path, JSON.stringify(record).slice(0, -1));
    await expect(io.load("one")).rejects.toThrow(SyntaxError);
  } finally {
    checkpoints.close();
    await rm(dir, { recursive: true, force: true });
  }
});
