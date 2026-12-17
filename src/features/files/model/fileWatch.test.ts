import { afterEach, describe, expect, it, vi } from "vitest";

const statFiles = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/tauri/fs", () => ({ statFiles, statFilesSettled: statFiles }));

import {
  invalidateWatchedFiles,
  nudgeWatchedFiles,
  syncWatchedMtime,
  watchFile,
} from "./fileWatch";

describe("file watch", () => {
  const stops: Array<() => void> = [];

  afterEach(() => {
    while (stops.length > 0) stops.pop()?.();
    statFiles.mockReset();
  });

  it("notifies on the initial sample and stays quiet for an unchanged mtime", async () => {
    statFiles.mockResolvedValue([{ path: "/repo/README.md", mtimeMs: 2 }]);
    const changed = vi.fn();
    stops.push(watchFile("/repo/README.md", changed));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());

    nudgeWatchedFiles(["/repo/README.md"]);

    await vi.waitFor(() => expect(statFiles).toHaveBeenCalledTimes(2));
    expect(changed).toHaveBeenCalledOnce();
  });

  it("notifies when a later sample observes a different mtime", async () => {
    statFiles
      .mockResolvedValueOnce([{ path: "/repo/README.md", mtimeMs: 2 }])
      .mockResolvedValueOnce([{ path: "/repo/README.md", mtimeMs: 3 }]);
    const changed = vi.fn();
    stops.push(watchFile("/repo/README.md", changed));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());

    nudgeWatchedFiles(["/repo/README.md"]);

    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  });

  it("keeps local results and does not read an unreachable machine as a deletion", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const remote = "remote://box/repo/a.ts";
    let localMtime = 2;
    let online = false;
    statFiles.mockImplementation(async (paths: string[]) =>
      paths.map((path) =>
        path !== remote
          ? { path, mtimeMs: localMtime }
          : online
            ? { path, mtimeMs: 7 }
            : { path, unavailable: new Error("offline") },
      ),
    );
    const localChanged = vi.fn();
    const remoteChanged = vi.fn();
    stops.push(watchFile("/repo/a.ts", localChanged));
    stops.push(watchFile(remote, remoteChanged));
    await vi.waitFor(() => expect(localChanged).toHaveBeenCalledOnce());
    expect(remoteChanged).not.toHaveBeenCalled();

    localMtime = 3;
    nudgeWatchedFiles();
    await vi.waitFor(() => expect(localChanged).toHaveBeenCalledTimes(2));
    expect(remoteChanged).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();

    online = true;
    nudgeWatchedFiles();
    await vi.waitFor(() => expect(remoteChanged).toHaveBeenCalledOnce());
    warn.mockRestore();
  });

  it("passes each sample's time so a listener can tell it from the text it holds", async () => {
    statFiles
      .mockResolvedValueOnce([{ path: "/repo/a.ts", mtimeMs: 2 }])
      .mockResolvedValueOnce([{ path: "/repo/a.ts", mtimeMs: 5 }]);
    const changed = vi.fn();
    stops.push(watchFile("/repo/a.ts", changed, 2));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(2));
    nudgeWatchedFiles(["/repo/a.ts"]);
    await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(5));
    invalidateWatchedFiles(["/repo/a.ts"]);
    expect(changed).toHaveBeenLastCalledWith(undefined);
  });

  it("tells a late watcher at once when the path was sampled at another time than its text", async () => {
    statFiles.mockResolvedValue([{ path: "/repo/a.ts", mtimeMs: 7 }]);
    const first = vi.fn();
    stops.push(watchFile("/repo/a.ts", first));
    await vi.waitFor(() => expect(first).toHaveBeenCalledWith(7));
    const current = vi.fn();
    const stale = vi.fn();
    stops.push(watchFile("/repo/a.ts", current, 7));
    stops.push(watchFile("/repo/a.ts", stale, 6));
    await vi.waitFor(() => expect(stale).toHaveBeenCalledWith(7));
    await vi.waitFor(() => expect(statFiles).toHaveBeenCalledTimes(3));
    expect(current).not.toHaveBeenCalled();
    expect(stale).toHaveBeenCalledOnce();
  });

  it("does not duplicate an invalidation while resetting its baseline", async () => {
    statFiles.mockResolvedValue([{ path: "/repo/README.md", mtimeMs: 2 }]);
    const changed = vi.fn();
    stops.push(watchFile("/repo/README.md", changed));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());

    invalidateWatchedFiles(["/repo/README.md"]);

    await vi.waitFor(() => expect(statFiles).toHaveBeenCalledTimes(2));
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("keeps the known mtime when a post-save check cannot verify the file", async () => {
    const path = "/repo/saved.md";
    statFiles
      .mockResolvedValueOnce([{ path, mtimeMs: 7 }])
      .mockResolvedValueOnce([{ path, mtimeMs: null, unverified: true }])
      .mockResolvedValueOnce([{ path, mtimeMs: 7 }]);
    const changed = vi.fn();
    stops.push(watchFile(path, changed));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    await expect(syncWatchedMtime(path)).resolves.toBeUndefined();
    nudgeWatchedFiles([path]);
    await vi.waitFor(() => expect(statFiles).toHaveBeenCalledTimes(3));
    expect(changed).toHaveBeenCalledOnce();
  });

  it("does not report an unverified stat as a file deletion", async () => {
    statFiles
      .mockResolvedValueOnce([{ path: "/repo/protected.md", mtimeMs: 2 }])
      .mockResolvedValueOnce([{ path: "/repo/protected.md", mtimeMs: null, unverified: true }]);
    const changed = vi.fn();
    stops.push(watchFile("/repo/protected.md", changed));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(2));

    nudgeWatchedFiles(["/repo/protected.md"]);

    await vi.waitFor(() => expect(statFiles).toHaveBeenCalledTimes(2));
    expect(changed).toHaveBeenCalledOnce();
  });
});
