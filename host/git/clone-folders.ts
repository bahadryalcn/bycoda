import { lstat, mkdir, rm, rmdir } from "node:fs/promises";
import type { CloneFolderPorts } from "../domains/projects/clone";

const identity = (path: string) => lstat(path, { bigint: true });

export const cloneFolders: CloneFolderPorts = {
  exists: (path) =>
    identity(path).then(
      () => true,
      () => false,
    ),
  async claim(path) {
    try {
      await mkdir(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    const claimed = await identity(path).catch(async (error: unknown) => {
      // Git hasn't started. Only an empty directory can be ours here.
      await rmdir(path).catch(() => {});
      throw error;
    });
    return async () => {
      // A user may have moved the checkout and reused its name during the transfer.
      const current = await identity(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (current?.isDirectory() && current.dev === claimed.dev && current.ino === claimed.ino)
        await rm(path, { recursive: true, force: true, maxRetries: 3 });
    };
  },
};
