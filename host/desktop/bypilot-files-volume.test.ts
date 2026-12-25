import {
  access,
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { manageByPilotFile } from "./bypilot-files";

// One disk in a test run: make a link from a user document answer like another volume.
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    link: async (from: string, to: string) => {
      if (!from.includes(".bypilot-"))
        throw Object.assign(new Error("EXDEV: cross-device link"), { code: "EXDEV" });
      return real.link(from, to);
    },
  };
});

it("moves to another volume with its times and mode, and keeps the source when stopped", async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "bypilot-volume-"));
  try {
    const source = join(dir, "a.txt");
    const destination = join(dir, "b.txt");
    await writeFile(source, "kept");
    const old = new Date("2020-01-02T00:00:00Z");
    await utimes(source, old, old);
    await chmod(source, 0o444);
    const command = {
      op: "files.manage" as const,
      requestId: "move",
      action: "rename" as const,
      path: source,
      destination,
    };
    let calls = 0;
    await expect(
      manageByPilotFile(command, async () => {
        if (++calls === 3) throw new Error("stopped");
      }),
    ).rejects.toThrow("stopped");
    expect(await readFile(source, "utf8")).toBe("kept");
    await expect(access(destination)).rejects.toThrow();

    await manageByPilotFile(command, async () => {});
    const moved = await stat(destination);
    expect(moved.mtime.toISOString()).toBe(old.toISOString());
    expect(moved.mode & 0o200).toBe(0);
    await expect(access(source)).rejects.toThrow();
    await chmod(destination, 0o644);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
