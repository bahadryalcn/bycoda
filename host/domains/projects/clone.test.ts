import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { browseHostDirectories } from "../../browser/browse";
import { cloneFolders as folders } from "../../git/clone-folders";
import { hostGitExec } from "../../git/git-exec-pool";
import {
  cloneProgress,
  cloneRepository,
  inferCloneName,
  resolveCloneDestination,
  runGitClone,
  validateCloneName,
  validateCloneUrl,
  type CloneExec,
} from "./clone";
import { createProjectsService } from "./service";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const { exists } = folders;
async function temp() {
  const root = await mkdtemp(join(tmpdir(), "bycoda-clone-"));
  roots.push(root);
  return root;
}

it("accepts only network git URLs and never an option", () => {
  for (const ok of [
    "https://github.com/a/b.git",
    "http://host/a/b",
    "ssh://git@host/a/b.git",
    "git://host/a/b",
    "git@github.com:a/b.git",
  ])
    expect(validateCloneUrl(`  ${ok} `)).toBe(ok);
  for (const bad of [
    "",
    "--upload-pack=evil",
    "-c x=y",
    "file:///etc",
    "/local/path",
    "ext::sh -c id",
    "https://host/a b",
    "https://host/a\nb",
    `https://host/${"a".repeat(3000)}`,
  ])
    expect(() => validateCloneUrl(bad)).toThrow("Enter an https, ssh, or git URL");
});

it("infers the repository name and validates a custom name", () => {
  expect(inferCloneName("https://github.com/a/b.git")).toBe("b");
  expect(inferCloneName("git@github.com:a/tool/")).toBe("tool");
  expect(() => inferCloneName("https://host/..")).toThrow();
  for (const bad of ["", " x", "a/b", "a\\b", "..", "-rf", "con", "x."])
    expect(() => validateCloneName(bad)).toThrow("Invalid folder name");
  expect(validateCloneName("my-repo")).toBe("my-repo");
});

it("refuses an existing destination", async () => {
  const root = await temp();
  await mkdir(join(root, "taken"));
  await expect(resolveCloneDestination(root, "taken", exists)).rejects.toThrow("already exists");
  await expect(resolveCloneDestination(root, "fresh", exists)).resolves.toBe(join(root, "fresh"));
});

it("runs the clone with a validated destination and records progress", async () => {
  const root = await temp();
  const run = vi.fn(async () => {});
  const result = await cloneRepository(
    { url: "https://github.com/a/b.git", parentPath: root, operationId: "op1" },
    root,
    run,
    folders,
  );
  expect(result).toEqual({ path: join(root, "b") });
  expect(run).toHaveBeenCalledWith("https://github.com/a/b.git", join(root, "b"), {
    operationId: "op1",
  });
  expect(cloneProgress("op1")?.state).toBe("done");
  await expect(
    cloneRepository(
      { url: "https://h/a/c", parentPath: root, operationId: "op2" },
      root,
      async () => {
        throw new Error("boom");
      },
      folders,
    ),
  ).rejects.toThrow("boom");
  expect(cloneProgress("op2")?.state).toBe("failed");
});

it("never removes or clones into a folder that existed before the call", async () => {
  const root = await temp();
  await mkdir(join(root, "mine"));
  await writeFile(join(root, "mine", "keep.txt"), "kept");
  const run = vi.fn(async () => {});
  await expect(
    cloneRepository(
      { url: "https://h/a/mine", parentPath: root, name: "mine" },
      root,
      run,
      folders,
    ),
  ).rejects.toThrow("already exists");
  expect(run).not.toHaveBeenCalled();
  await expect(readFile(join(root, "mine", "keep.txt"), "utf8")).resolves.toBe("kept");
});

it("removes the partial folder a failed clone claimed, so a retry can use the name", async () => {
  const root = await temp();
  await expect(
    cloneRepository(
      { url: "https://h/a/retry", parentPath: root, name: "retry" },
      root,
      async (_url, dest) => {
        await mkdir(join(dest, "partial"));
        throw new Error("network down");
      },
      folders,
    ),
  ).rejects.toThrow("network down");
  await expect(exists(join(root, "retry"))).resolves.toBe(false);
  const run = vi.fn(async () => {});
  await expect(
    cloneRepository(
      { url: "https://h/a/retry", parentPath: root, name: "retry" },
      root,
      run,
      folders,
    ),
  ).resolves.toEqual({ path: join(root, "retry") });
});

it("uses the network pool deadline and reports a clone timeout", async () => {
  const exec = vi.fn().mockRejectedValue(Object.assign(new Error("timed out"), { killed: true }));
  await expect(
    runGitClone("https://h/a/b", "/x/b", {
      exec,
      deadlineMs: 5,
    }),
  ).rejects.toThrow("git clone timed out");
  expect(exec).toHaveBeenCalledWith(
    "git",
    ["clone", "--progress", "--", "https://h/a/b", "/x/b"],
    expect.objectContaining({ lane: "clone", timeout: 5 }),
  );
});

it("service rejects a parent that is not an existing absolute directory", async () => {
  const service = createProjectsService({
    list: async () => [],
    directoryPorts: {
      browse: browseHostDirectories,
      directory: vi.fn(),
      createDirectory: vi.fn(),
      open: vi.fn(),
    },
  });
  const context = { authorized: vi.fn(async () => true) };
  await expect(
    service.clone({ url: "https://h/a/b", parentPath: "relative/dir" }, context),
  ).rejects.toThrow("absolute");
  await expect(
    service.clone(
      { url: "https://h/a/b", parentPath: join(tmpdir(), "bycoda-missing-xyz") },
      context,
    ),
  ).rejects.toThrow();
  await expect(service.clone({ url: "--evil", parentPath: tmpdir() }, context)).rejects.toThrow(
    "https, ssh, or git",
  );
});

const owner = { principalId: "phone", authorized: async () => true };
const other = { ...owner, principalId: "desktop" };
const operation = { operationId: "clone" };
const url = "https://example.invalid/source.git";
function cloneService(exec: CloneExec, customFolders = folders) {
  return createProjectsService({
    list: () => [],
    directoryPorts: {
      browse: browseHostDirectories,
      directory: vi.fn(),
      createDirectory: vi.fn(),
      open: vi.fn(),
    },
    clonePorts: { exec, folders: customFolders },
  });
}

it("parses split CR/LF Git output lossily and keeps the old progress response exact", async () => {
  const onProgress = vi.fn();
  await runGitClone(url, "/work/source", {
    operationId: "legacy",
    onProgress,
    exec: async (_file, _args, options) => {
      expect(options.env).toMatchObject({
        LANGUAGE: "",
        GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "",
      });
      const stderr = (line: string) => options.onOutput("stderr", Buffer.from(line));
      options.onOutput("stderr", Uint8Array.of(0xff));
      stderr("\nremote: Counting objects:  9% (1/11)\r\nReceiving objects:  38% (1/2), 81.");
      stderr("24 MiB | 12.90 MiB/s\rReceiving objects: 100% (2/2), 1.25 GiB | 7 KiB/s");
    },
  });
  expect(onProgress.mock.calls.map(([value]) => value)).toEqual([
    { phase: "Counting objects", percent: 9, receivedBytes: null, bytesPerSecond: null },
    {
      phase: "Receiving objects",
      percent: 38,
      receivedBytes: Math.round(81.24 * 1024 ** 2),
      bytesPerSecond: Math.round(12.9 * 1024 ** 2),
    },
    {
      phase: "Receiving objects",
      percent: 100,
      receivedBytes: 1.25 * 1024 ** 3,
      bytesPerSecond: 7 * 1024,
    },
  ]);
  expect(cloneProgress("legacy")).toEqual({
    state: "running",
    phase: "Receiving objects",
    percent: 100,
  });
});

it.each([
  ["access", "Permission denied (publickey).\nfatal: Could not read from remote repository."],
  ["access", "fatal: could not read Username for 'https://host': terminal prompts disabled"],
  ["host-key", "Host key verification failed.\nfatal: Could not read from remote repository."],
  ["not-found", "remote: Repository not found."],
  ["network", "fatal: Could not resolve host: example.invalid"],
  ["timeout", "Connection timed out"],
  ["git-missing", ""],
  ["failed", "fatal: unknown error"],
])("classifies %s without disclosing credentials", async (code, message) => {
  const privateUrl = "https://user:password@example.invalid/source.git?token=secret";
  const exec: CloneExec = async (_file, _args, options) => {
    options.onOutput("stderr", Buffer.from(message + " " + privateUrl));
    throw Object.assign(new Error(privateUrl), { code: code === "git-missing" ? "ENOENT" : 128 });
  };
  await expect(runGitClone(privateUrl, "/work/source", { exec })).rejects.toMatchObject({
    code,
    message: expect.not.stringMatching(/user:|password|secret/),
  });
});

it("clones a real repository once across retries and keeps it after cancel or shutdown", async () => {
  const parentPath = await temp();
  const source = join(parentPath, "upstream");
  const git = (...args: string[]) => hostGitExec.exec("git", args, { timeout: 10_000 });
  await git("init", source);
  await writeFile(join(source, "tracked.txt"), "contents");
  await git("-C", source, "add", "tracked.txt");
  await git(
    "-C",
    source,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "initial",
  );
  const exec = vi.fn<CloneExec>((file, args, options) => {
    expect(options.timeout).toBe(60 * 60_000);
    return hostGitExec.exec(
      file,
      args.map((arg) => (arg === url ? source : arg)),
      options,
    );
  });
  const service = cloneService(exec);
  const params = { ...operation, parentPath, url };
  const start = () => service.cloneStart(params, owner);
  const [first, retry] = await Promise.all([start(), start()]);
  expect(retry).toEqual(first);
  expect(first).toEqual({ ...operation, path: join(parentPath, "source") });
  await vi.waitFor(
    async () => {
      expect((await service.cloneStatus(operation, owner)).clone?.state).toBe("done");
    },
    { timeout: 10_000 },
  );
  expect(await start()).toEqual(first);
  expect(exec).toHaveBeenCalledTimes(1);
  expect(await service.cloneCancel(operation, owner)).toEqual({ cancelled: false });
  await service.closeCloneJobs();
  expect(await readFile(join(first.path, "tracked.txt"), "utf8")).toBe("contents");
}, 20_000);

it.each(["cancel", "shutdown"])(
  "waits for a live Git process on %s before cleanup",
  async (action) => {
    const parentPath = await temp();
    const connected = Promise.withResolvers<Socket>();
    const server = createServer((socket) => connected.resolve(socket));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing local Git port");
    const service = cloneService(hostGitExec.exec.bind(hostGitExec));
    const request = new AbortController();
    const params = { ...operation, parentPath, url: "git://127.0.0.1:" + address.port + "/source" };
    let socket: Socket | undefined;
    try {
      const { path } = await service.cloneStart(params, { ...owner, signal: request.signal });
      socket = await connected.promise;
      // A force-killed Windows Git can reset the connection instead of sending FIN.
      const closed = new Promise<void>((resolve, reject) => {
        socket!.once("error", (error: NodeJS.ErrnoException) => {
          if (error.code !== "ECONNRESET") reject(error);
        });
        socket!.once("close", () => resolve());
      });
      socket.resume();
      request.abort();
      expect((await service.cloneStatus(operation, owner)).clone?.state).toBe("running");
      expect(await service.cloneStatus(operation, other)).toEqual({ clone: null });
      expect(await service.cloneCancel(operation, other)).toEqual({ cancelled: false });
      expect(await exists(path)).toBe(true);
      if (action === "shutdown") await service.closeCloneJobs();
      else expect(await service.cloneCancel(operation, owner)).toEqual({ cancelled: true });
      expect(await exists(path)).toBe(false);
      await closed;
      expect(await service.cloneCancel(operation, owner)).toEqual({ cancelled: true });
      expect((await service.cloneStatus(operation, owner)).clone?.state).toBe("cancelled");
    } finally {
      socket?.destroy();
      server.close();
      await service.closeCloneJobs();
    }
  },
  15_000,
);

it("keeps a successful checkout even if cancel races the process result", async () => {
  const parentPath = await temp();
  const service = cloneService(async (_file, _args, options) => {
    await once(options.signal!, "abort");
  });
  const { path } = await service.cloneStart({ ...operation, parentPath, url }, owner);
  expect(await service.cloneCancel(operation, owner)).toEqual({ cancelled: false });
  expect((await service.cloneStatus(operation, owner)).clone?.state).toBe("done");
  expect(await exists(path)).toBe(true);
});

it("preserves the classified clone error with a fixed cleanup warning when background cleanup fails", async () => {
  const parentPath = await temp();
  const redirectedSecretUrl = "https://user:secret-pass@example.invalid/source.git?token=topsecret";
  const failingFolders = {
    exists: folders.exists,
    claim: async (target: string) => {
      const realRemove = await folders.claim(target);
      if (!realRemove) return false;
      return async () => {
        throw new Error("EACCES: raw-filesystem-secret-path");
      };
    },
  };
  const service = cloneService(async (_file, _args, options) => {
    options.onOutput(
      "stderr",
      Buffer.from(
        `Permission denied (publickey).\nfatal: Could not read from remote repository ${redirectedSecretUrl}`,
      ),
    );
    throw Object.assign(new Error(redirectedSecretUrl), { code: 128 });
  }, failingFolders);

  await service.cloneStart({ operationId: "access-fail", parentPath, url }, owner);
  await vi.waitFor(async () => {
    const { clone } = await service.cloneStatus({ operationId: "access-fail" }, owner);
    expect(clone?.state).toBe("failed");
    expect(clone?.error?.code).toBe("access");
    expect(clone?.error?.message).toContain("Could not read from remote repository");
    expect(clone?.error?.message).toContain("partial clone folder could not be removed");
    expect(clone?.error?.message).not.toMatch(
      /secret-pass|topsecret|raw-filesystem-secret-path|EACCES/,
    );
  });
});

it("reports failed instead of cancelled when background cancellation cleanup fails", async () => {
  const parentPath = await temp();
  const failingFolders = {
    exists: folders.exists,
    claim: async (target: string) => {
      const realRemove = await folders.claim(target);
      if (!realRemove) return false;
      return async () => {
        throw new Error("EBUSY: raw-lock-path");
      };
    },
  };
  const service = cloneService(async (_file, _args, options) => {
    await once(options.signal!, "abort");
    throw Object.assign(new Error("aborted"), { killed: true });
  }, failingFolders);

  await service.cloneStart({ operationId: "cancel-fail", parentPath, url }, owner);
  expect(await service.cloneCancel({ operationId: "cancel-fail" }, owner)).toEqual({
    cancelled: false,
  });
  const { clone } = await service.cloneStatus({ operationId: "cancel-fail" }, owner);
  expect(clone?.state).toBe("failed");
  expect(clone?.error).toEqual({ code: "failed", message: "Could not remove the partial clone" });
});

it("never removes another folder that took the claimed path", async () => {
  const parentPath = await temp();
  const service = cloneService(async (_file, _args, options) => {
    await once(options.signal!, "abort");
    throw new Error("aborted");
  });
  const { path } = await service.cloneStart({ ...operation, parentPath, url }, owner);
  await rename(path, join(parentPath, "moved"));
  await mkdir(path);
  await writeFile(join(path, "keep"), "mine");
  await service.closeCloneJobs();
  expect(await readFile(join(path, "keep"), "utf8")).toBe("mine");
});
