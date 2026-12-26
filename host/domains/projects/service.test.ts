import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browseHostDirectories, createHostDirectory } from "../../browser/browse";
import { HostDomainRefusalError } from "../context";
import { cloneFolders } from "../../git/clone-folders";
import { createProjectsService } from "./service";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bycoda-project-domain-"));
  roots.push(root);
  const context = { authorized: vi.fn(async () => true) };
  const project = { id: "project", cwd: root, name: "Fixture" };
  const directoryPorts = {
    directory: vi.fn(async () => ({
      version: 1 as const,
      privacyReady: false,
      projects: [],
      groups: [],
    })),
    browse: browseHostDirectories,
    createDirectory: createHostDirectory,
    open: vi.fn(async (_cwd: string, authorize: () => Promise<boolean>) => {
      await authorize();
      return project;
    }),
  };
  return {
    root,
    context,
    directoryPorts,
    service: createProjectsService({ list: async () => [project], directoryPorts }),
  };
}
it("preserves directory navigation and creates exactly one child without overwriting", async () => {
  const f = await fixture();
  await writeFile(join(f.root, "file.txt"), "not a directory");
  const created = await f.service.createDirectory({ path: f.root, name: "child" }, f.context);
  expect(created.path).toBe(join(f.root, "child"));
  expect(created.parent).toBe(f.root);
  expect((await f.service.browse({ path: f.root }, f.context)).entries).toEqual([
    { name: "child", path: created.path },
  ]);
  await expect(
    f.service.createDirectory({ path: f.root, name: "child" }, f.context),
  ).rejects.toThrow();
  for (const name of ["../escape", "a/b", "..", "NUL", "trailing."])
    await expect(f.service.createDirectory({ path: f.root, name }, f.context)).rejects.toThrow();
  await expect(f.service.browse({ path: "relative" }, f.context)).rejects.toThrow("absolute");
});
it("rechecks the real mkdir effect after asynchronous directory discovery", async () => {
  const f = await fixture();
  f.directoryPorts.createDirectory = (path, name, authorize) =>
    createHostDirectory(path, name, async () => {
      f.context.authorized.mockResolvedValue(false);
      await authorize?.();
    });
  await expect(
    f.service.createDirectory({ path: f.root, name: "denied" }, f.context),
  ).rejects.toThrow("revoked");
  await expect(stat(join(f.root, "denied"))).rejects.toThrow();
});
it("rechecks directory/list disclosure and grants at the injected open effect", async () => {
  const f = await fixture();
  expect(await f.service.directory({}, f.context)).toEqual({
    version: 1,
    privacyReady: false,
    projects: [],
    groups: [],
  });
  f.directoryPorts.directory.mockImplementation(async () => {
    f.context.authorized.mockResolvedValue(false);
    return { version: 1, privacyReady: false, projects: [], groups: [] };
  });
  await expect(f.service.directory({}, f.context)).rejects.toThrow("revoked");
  f.context.authorized.mockResolvedValue(true);
  f.directoryPorts.open.mockImplementation(async (_cwd, authorize) => {
    f.context.authorized.mockResolvedValue(false);
    await authorize();
    return { id: "no", cwd: "no", name: "no" };
  });
  await expect(f.service.open({ cwd: f.root }, f.context)).rejects.toThrow("revoked");
  const legacy = createProjectsService({ list: async () => ["retained"] });
  expect(await legacy.list()).toEqual(["retained"]);
  await expect(legacy.list({}, f.context)).rejects.toThrow("revoked");
});
it("refuses a missing folder as a known outcome and passes other failures through", async () => {
  const f = await fixture();
  const gone = join(f.root, "gone");
  f.directoryPorts.open.mockRejectedValueOnce(
    Object.assign(new Error(`ENOENT: no such file or directory, realpath '${gone}'`), {
      code: "ENOENT",
    }),
  );
  const error: unknown = await f.service.open({ cwd: gone }, f.context).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(HostDomainRefusalError);
  expect(error).toMatchObject({
    code: "PROJECT_FOLDER_MISSING",
    category: "validation",
    retryable: false,
    delivery: "not-sent",
    message: `Project folder not found on this machine: ${gone}`,
  });
  f.directoryPorts.open.mockRejectedValueOnce(new Error("database is locked"));
  await expect(f.service.open({ cwd: f.root }, f.context)).rejects.toThrow("database is locked");
});
it("keeps strict WS params and tolerant HTTP extension fields without retries", async () => {
  const f = await fixture();
  await expect(f.service.open({ cwd: f.root, extension: true }, f.context)).rejects.toThrow();
  expect(f.directoryPorts.open).not.toHaveBeenCalled();
  await f.service.open({ cwd: f.root, extension: true }, f.context, { legacy: true });
  expect(f.directoryPorts.open).toHaveBeenCalledTimes(1);
});

it("releases a claimed folder when start loses authority and allows the same ID to retry", async () => {
  const f = await fixture();
  const context = { ...f.context, principalId: "phone" };
  const exec = vi.fn(async () => {});
  const claim = vi.fn(cloneFolders.claim);
  const service = createProjectsService({
    list: () => [],
    directoryPorts: f.directoryPorts,
    clonePorts: { exec, folders: { ...cloneFolders, claim } },
  });
  const operation = { operationId: "start" };
  const params = { ...operation, parentPath: f.root, url: "https://example.invalid/project" };
  await expect(service.cloneStart({ ...params, parentPath: "relative" }, context)).rejects.toThrow(
    "absolute",
  );
  expect(claim).not.toHaveBeenCalled();
  claim.mockImplementationOnce(async (path) => {
    const cleanup = await cloneFolders.claim(path);
    context.authorized.mockResolvedValue(false);
    return cleanup;
  });
  await expect(service.cloneStart(params, context)).rejects.toThrow("revoked");
  expect(exec).not.toHaveBeenCalled();
  const path = join(f.root, "project");
  await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(service.cloneStatus(operation, context)).rejects.toThrow("revoked");
  await expect(service.cloneCancel(operation, context)).rejects.toThrow("revoked");
  context.authorized.mockResolvedValue(true);
  expect(await service.cloneStatus(operation, context)).toEqual({ clone: null });
  expect(await service.cloneStart(params, context)).toEqual({ ...operation, path });
  await service.closeCloneJobs();
});

it("bounds running jobs across devices and expires settled results after ten minutes", async () => {
  const f = await fixture();
  const context = { ...f.context, principalId: "first" };
  const service = createProjectsService({
    list: () => [],
    directoryPorts: f.directoryPorts,
    clonePorts: {
      folders: cloneFolders,
      exec: (_file, _args, { signal }) =>
        new Promise((_resolve, reject) => {
          signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    },
  });
  const start = (name: string, operationId = name, principalId = "first") =>
    service.cloneStart(
      { url: "https://example.invalid/repo", name, parentPath: f.root, operationId },
      { ...context, principalId },
    );
  const operation = { operationId: "one" };
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    await Promise.all([start("one"), start("two", "one", "second"), start("three"), start("four")]);
    await expect(start("five")).rejects.toThrow("Too many");
    expect(await cloneFolders.exists(join(f.root, "five"))).toBe(false);
    expect(await service.cloneCancel(operation, context)).toEqual({ cancelled: true });
    expect(
      (await service.cloneStatus(operation, { ...context, principalId: "second" })).clone?.state,
    ).toBe("running");
    await start("five");
    vi.advanceTimersByTime(600_000 - 1);
    expect((await service.cloneStatus(operation, context)).clone?.state).toBe("cancelled");
    vi.advanceTimersByTime(1);
    expect(await service.cloneStatus(operation, context)).toEqual({ clone: null });
  } finally {
    vi.useRealTimers();
    await service.closeCloneJobs();
  }
  await expect(start("six")).rejects.toThrow("closing");
});
