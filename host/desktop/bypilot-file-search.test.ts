import { expect, it, vi } from "vitest";
import { DesktopControlResponseSchema } from "../../src/shared/model/host-contracts/desktop-control";
import { searchByPilotFiles } from "./bypilot-file-search";

const options = {
  platform: "darwin" as const,
  query: "report",
  limit: 2,
  indexed: true,
  indexResults: [],
  roots: ["/root"],
  timeoutMs: 1500,
  statPath: async (file: string) => ({
    isFile: () => true,
    isDirectory: () => false,
    mtimeMs: file.includes("new") ? 2000 : 1000,
  }),
};
function file(name: string) {
  return { name, isDirectory: () => false };
}

it("preserves the newest scoped results, rejects out-of-scope Spotlight paths and flags truncation", async () => {
  const statPath = vi.fn(options.statPath);
  const result = await searchByPilotFiles({
    ...options,
    statPath,
    folder: "/root",
    indexResults: [
      "/root/report-a",
      "/root/report-a",
      "/root2/report-b",
      "/root/../report-cross",
      "/root/other",
    ],
    readDir: async () => [file("report-a"), file("report-c"), file("report-new")],
  });
  expect(statPath).toHaveBeenCalledTimes(3);
  expect(result.files.map((x) => x.path)).toEqual(["/root/report-new", "/root/report-a"]);
  expect(result.fileSearch).toEqual({
    partial: true,
    indexed: true,
    visited: 3,
    reasons: ["limit"],
  });
  expect(DesktopControlResponseSchema.parse(result)).toEqual(result);
  expect(DesktopControlResponseSchema.parse({ files: [] })).toEqual({ files: [] });
});

it("stops before the next file batch after a voice interruption", async () => {
  const controller = new AbortController();
  const statPath = vi.fn(options.statPath);
  await expect(
    searchByPilotFiles({
      ...options,
      statPath,
      signal: controller.signal,
      readDir: async () => {
        controller.abort(new Error("interrupted"));
        return [file("report.txt")];
      },
    }),
  ).rejects.toThrow("interrupted");
  expect(statPath).not.toHaveBeenCalled();
});

it("bounds stalled volume reads and keeps fast sibling matches", async () => {
  vi.useFakeTimers();
  try {
    const pending = searchByPilotFiles({
      ...options,
      indexed: false,
      roots: ["/slow", "/fast"],
      readDir: async (path) =>
        path === "/slow" ? new Promise<never>(() => {}) : [file("report.txt")],
    });
    await vi.advanceTimersByTimeAsync(options.timeoutMs);
    const result = await pending;
    expect(result.files.map((x) => x.path)).toEqual(["/fast/report.txt"]);
    expect(result.fileSearch).toMatchObject({
      partial: true,
      indexed: false,
      reasons: ["scope", "timeout"],
    });
  } finally {
    vi.useRealTimers();
  }
});

it("marks index-only output as incomplete and deduplicates Windows paths without another walk", async () => {
  const readDir = vi.fn(async () => []);
  const result = await searchByPilotFiles({
    ...options,
    platform: "win32",
    limit: 1,
    readDir,
    indexResults: ["C:\\report.txt", "C:\\REPORT.txt"],
  });
  expect(readDir).not.toHaveBeenCalled();
  expect(result.files).toHaveLength(1);
  expect(result.fileSearch).toEqual({
    partial: true,
    indexed: true,
    visited: 0,
    reasons: ["scope", "index_only"],
  });
});
