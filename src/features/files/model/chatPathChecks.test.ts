import { expect, it, vi } from "vitest";
import { statFilesSettled } from "../../../platform/tauri/fs";
import { chatPathInfo, existingChatPath } from "./chatPathChecks";
vi.mock("../../../platform/tauri/fs", () => ({ statFilesSettled: vi.fn() }));

it("batches ambiguous references and recognizes only existing files and folders", async () => {
  vi.mocked(statFilesSettled).mockResolvedValueOnce([
    { path: "/repo/src/components", isDir: true, mtimeMs: null },
    { path: "/repo/currentTime/read", isDir: false, mtimeMs: null },
    { path: "/repo/src/app", isDir: false, mtimeMs: 4 },
  ]);
  const results = await Promise.all([
    existingChatPath("/repo/src/components"),
    existingChatPath("/repo/currentTime/read"),
    existingChatPath("/repo/src/app"),
    existingChatPath("/repo/src/components"),
  ]);
  expect(results).toEqual([true, false, true, true]);
  expect(statFilesSettled).toHaveBeenCalledTimes(1);
  expect(statFilesSettled).toHaveBeenCalledWith([
    "/repo/src/components",
    "/repo/currentTime/read",
    "/repo/src/app",
  ]);
});

it("reuses completed results until TTL expires but retries failed owner reads", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  vi.mocked(statFilesSettled).mockResolvedValueOnce([
    { path: "/ttl/new", isDir: false, mtimeMs: 1 },
  ]);
  expect(await existingChatPath("/ttl/new")).toBe(true);
  expect(await existingChatPath("/ttl/new")).toBe(true);
  now.mockReturnValue(7000);
  vi.mocked(statFilesSettled).mockResolvedValueOnce([]);
  expect(await existingChatPath("/ttl/new")).toBe(false);
  vi.mocked(statFilesSettled).mockRejectedValueOnce(new Error("offline"));
  expect(await existingChatPath("/ttl/error")).toBe(false);
  vi.mocked(statFilesSettled).mockResolvedValueOnce([
    { path: "/ttl/error", isDir: true, mtimeMs: null },
  ]);
  expect(await existingChatPath("/ttl/error")).toBe(true);
  now.mockRestore();
});

it("tells a folder from a file and a missing path", async () => {
  vi.mocked(statFilesSettled).mockResolvedValueOnce([
    { path: "/info/dir", isDir: true, mtimeMs: null },
    { path: "/info/file.txt", isDir: false, mtimeMs: 2 },
    { path: "/info/none", isDir: false, mtimeMs: null },
  ]);
  expect(
    await Promise.all(["/info/dir", "/info/file.txt", "/info/none"].map(chatPathInfo)),
  ).toEqual([
    { exists: true, isDir: true },
    { exists: true, isDir: false },
    { exists: false, isDir: false, missing: true },
  ]);
});

it("leaves the missing status unknown when metadata cannot be read", async () => {
  vi.mocked(statFilesSettled).mockRejectedValueOnce(new Error("offline"));
  await expect(chatPathInfo("remote://office/work/report.pdf")).resolves.toEqual({
    exists: false,
    isDir: false,
  });
});

it("keeps healthy machines' answers when another machine is unreachable", async () => {
  vi.mocked(statFilesSettled).mockResolvedValueOnce([
    { path: "/local/a.ts", isDir: false, mtimeMs: 3 },
    { path: "remote://down/work/b.ts", unavailable: new Error("offline") },
    { path: "remote://up/work/c.ts", isDir: false, mtimeMs: null },
  ]);
  expect(
    await Promise.all(
      ["/local/a.ts", "remote://down/work/b.ts", "remote://up/work/c.ts"].map(chatPathInfo),
    ),
  ).toEqual([
    { exists: true, isDir: false },
    { exists: false, isDir: false },
    { exists: false, isDir: false, missing: true },
  ]);
  // The unreachable machine's path is asked again instead of being cached as missing.
  vi.mocked(statFilesSettled).mockResolvedValueOnce([
    { path: "remote://down/work/b.ts", isDir: false, mtimeMs: 9 },
  ]);
  expect(await chatPathInfo("remote://down/work/b.ts")).toEqual({ exists: true, isDir: false });
});

it("never reports a path the machine refused to look at as missing", async () => {
  vi.mocked(statFilesSettled).mockResolvedValueOnce([
    { path: "/outside/notes.md", isDir: false, mtimeMs: null, unverified: true },
  ]);
  expect(await chatPathInfo("/outside/notes.md")).toEqual({ exists: false, isDir: false });
  vi.mocked(statFilesSettled).mockResolvedValueOnce([
    { path: "/outside/notes.md", isDir: false, mtimeMs: 5 },
  ]);
  expect(await chatPathInfo("/outside/notes.md")).toEqual({ exists: true, isDir: false });
});

it("splits large batches to at most 64 paths per stat call and caches verified results", async () => {
  vi.mocked(statFilesSettled).mockReset();
  const seenBatchSizes: number[] = [];
  vi.mocked(statFilesSettled).mockImplementation(async (paths) => {
    seenBatchSizes.push(paths.length);
    if (paths.length > 64) {
      return paths.map((path) => ({ path, unavailable: new Error("Too many paths") }));
    }
    return paths.map((path) => ({ path, isDir: false, mtimeMs: 1 }));
  });
  const paths = Array.from({ length: 201 }, (_, i) => `remote://mock/batch-201/${i}`);
  const first = await Promise.all(paths.map(chatPathInfo));
  expect(first.every((entry) => entry.exists)).toBe(true);
  expect(seenBatchSizes.every((size) => size > 0 && size <= 64)).toBe(true);
  const callsAfterFirst = vi.mocked(statFilesSettled).mock.calls.length;
  const second = await Promise.all(paths.map(chatPathInfo));
  expect(second.every((entry) => entry.exists)).toBe(true);
  expect(vi.mocked(statFilesSettled)).toHaveBeenCalledTimes(callsAfterFirst);
});

it("stops remaining chunks for an offline machine in the same large batch without blocking local checks", async () => {
  vi.mocked(statFilesSettled).mockReset();
  vi.mocked(statFilesSettled).mockImplementation(async (paths) =>
    paths.map((path) =>
      path.startsWith("remote://offline/")
        ? { path, unavailable: new Error("offline") }
        : { path, isDir: false, mtimeMs: 7 },
    ),
  );
  const remotePaths = Array.from({ length: 140 }, (_, i) => `remote://offline/batch/${i}`);
  const localPaths = ["/local/batch-ok.ts"];
  const results = await Promise.all([...remotePaths, ...localPaths].map(chatPathInfo));
  expect(results.slice(0, 140).every((entry) => !entry.exists && !entry.missing)).toBe(true);
  expect(results[140]).toEqual({ exists: true, isDir: false });
  const remoteCalls = vi
    .mocked(statFilesSettled)
    .mock.calls.filter(([chunk]) => chunk.some((p) => p.startsWith("remote://offline/")));
  // Chunk 1 failed completely, so chunks 2 and 3 for the same offline machine are skipped.
  expect(remoteCalls).toHaveLength(1);
});
