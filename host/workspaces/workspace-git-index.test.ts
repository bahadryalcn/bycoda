import { beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const processApi = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("../../src/shared/lib/processExecution.node", () => ({ execFileAsync: processApi.exec }));
vi.mock("../git/git-exec-pool", () => ({ hostGitExec: { exec: processApi.exec } }));
import { hostGitIndex, invalidateHostGitIndex } from "./workspace";

beforeEach(() => {
  invalidateHostGitIndex();
  processApi.exec.mockReset();
  processApi.exec.mockImplementation(async (_exe: string, args: string[]) => {
    let stdout = "";
    if (args.includes("--is-inside-work-tree")) stdout = `true\n\n${"a".repeat(40)}\n`;
    else if (args.includes("status"))
      stdout = "## feature...origin/feature [ahead 1]\0 M file.txt\0";
    else if (args.includes("--numstat")) stdout = "2\t1\tfile.txt\0";
    else if (args.includes("symbolic-ref") && args.includes("HEAD")) stdout = "feature\n";
    else if (args.includes("get-url")) stdout = "https://example.test/repo\n";
    else if (args.includes("@{upstream}")) stdout = "origin/feature\n";
    else if (args.includes("refs/remotes/origin/HEAD")) stdout = "origin/main\n";
    else if (args.includes("rev-list")) stdout = args.includes("--left-right") ? "0\t1\n" : "1\n";
    return { stdout, stderr: "" };
  });
});

it("reads file counts and branch identity without querying remote/ref synchronization", async () => {
  const result = await hostGitIndex("/repo", false);
  expect(result).toMatchObject({
    branch: "feature",
    head: "a".repeat(40),
    additions: 2,
    deletions: 1,
    remote: null,
    upstream: null,
  });
  expect(result.files).toEqual([expect.objectContaining({ relative: "file.txt", unstaged: true })]);
  const commands = processApi.exec.mock.calls.map((call) => call[1] as string[]);
  expect(commands.filter((args) => args.includes("--show-prefix"))).toEqual([
    expect.arrayContaining([
      "rev-parse",
      "--is-inside-work-tree",
      "--show-prefix",
      "--verify",
      "--quiet",
      "HEAD",
    ]),
  ]);
  expect(
    commands.some(
      (args) =>
        args.includes("remote") || args.includes("rev-list") || args.includes("for-each-ref"),
    ),
  ).toBe(false);
  expect(
    commands.some(
      (args) => args.includes("@{upstream}") || args.includes("refs/remotes/origin/HEAD"),
    ),
  ).toBe(false);
});

it("shares a full refresh with concurrent lightweight callers while retaining full metadata", async () => {
  const full = hostGitIndex("/repo");
  const files = hostGitIndex("/repo", false);
  expect(files).toBe(full);
  expect(await full).toMatchObject({
    remote: "origin",
    upstream: "origin/feature",
    defaultBranch: "main",
    ahead: 1,
  });
});

it("omits the operation-state probe only for stats-initiated index reads", async () => {
  const operationProbes = () =>
    processApi.exec.mock.calls.filter(
      ([, args]) => args.includes("--git-path") && args.includes("MERGE_HEAD"),
    );
  const stats = hostGitIndex("/repo", false, false);
  expect(hostGitIndex("/repo", false, false)).toBe(stats);
  expect(await stats).toMatchObject({ additions: 2, deletions: 1 });
  expect(operationProbes()).toHaveLength(0);

  const nextStats = hostGitIndex("/repo", false, false);
  const files = hostGitIndex("/repo", false);
  expect(files).not.toBe(nextStats);
  expect(hostGitIndex("/repo", false, false)).toBe(files);
  await Promise.all([nextStats, files]);
  expect(operationProbes()).toHaveLength(1);

  await hostGitIndex("/repo");
  expect(operationProbes()).toHaveLength(2);
});

it("shares scans without using a lightweight response as a full refresh", async () => {
  const files = hostGitIndex("/repo", false);
  const full = hostGitIndex("/repo");
  expect(full).not.toBe(files);
  expect(await files).toMatchObject({ remote: null });
  expect(await full).toMatchObject({ remote: "origin" });
  for (const arg of ["status", "--numstat"]) {
    expect(processApi.exec.mock.calls.filter(([, args]) => args.includes(arg))).toHaveLength(1);
  }
});

it("uses the fallback comparison for both ahead counts", async () => {
  const execute = processApi.exec.getMockImplementation()!;
  processApi.exec.mockImplementation(async (file, args, options) => {
    if (args.includes("status")) return { stdout: "## feature\0", stderr: "" };
    return execute(file, args, options);
  });
  await expect(hostGitIndex("/repo")).resolves.toMatchObject({ ahead: 1, aheadOfDefault: 1 });
  expect(processApi.exec.mock.calls.filter(([, args]) => args.includes("rev-list"))).toHaveLength(
    1,
  );
});

it("cancels a shared index probe only after the last reader leaves and starts fresh", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  processApi.exec.mockImplementationOnce((_file, _args, { signal }) => {
    started.resolve(signal);
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const a = new AbortController();
  const b = new AbortController();
  const full = hostGitIndex("/repo", true, true, a.signal);
  const files = hostGitIndex("/repo", false, true, b.signal);
  const probe = await started.promise;
  a.abort();
  await expect(full).rejects.toBe(a.signal.reason);
  expect(probe.aborted).toBe(false);
  b.abort();
  expect(probe.aborted).toBe(true);
  await expect(files).rejects.toBe(b.signal.reason);
  await expect(hostGitIndex("/repo")).resolves.toMatchObject({ additions: 2 });
});

it("does not replace a failed HEAD diff with staged-only counts", async () => {
  const execute = processApi.exec.getMockImplementation()!;
  processApi.exec.mockImplementation(async (file, args, options) => {
    if (args.includes("--numstat") && args.includes("HEAD")) throw new Error("diff failed");
    return execute(file, args, options);
  });
  await expect(hostGitIndex("/repo", false)).rejects.toThrow("diff failed");
  expect(processApi.exec.mock.calls.some(([, args]) => args.includes("--cached"))).toBe(false);
});

it("does not reuse a pre-mutation refresh after invalidation", async () => {
  const before = hostGitIndex("/repo", false);
  invalidateHostGitIndex("/repo");
  const after = hostGitIndex("/repo", false);
  expect(after).not.toBe(before);
  await Promise.all([before, after]);
});

it("retains a slow files refresh after a later full refresh has completed", async () => {
  const execute = processApi.exec.getMockImplementation()!;
  let release!: (value: { stdout: string; stderr: string }) => void;
  const entered = Promise.withResolvers<void>();
  processApi.exec.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
        entered.resolve();
      }),
  );
  const files = hostGitIndex("/repo", false);
  // Ensure the delayed probe belongs to the lightweight request.
  await entered.promise;
  const full = hostGitIndex("/repo");
  await full;
  expect(hostGitIndex("/repo", false)).toBe(files);
  release(await execute("git", ["rev-parse", "--is-inside-work-tree"]));
  await files;
});

it("retains the worktree and an empty HEAD when the quiet probe reports an unborn branch", async () => {
  processApi.exec.mockRejectedValueOnce(
    Object.assign(new Error("Command failed"), {
      code: 1,
      stdout: "true\r\n\r\n",
      stderr: "",
    }),
  );
  await expect(hostGitIndex("/repo", false)).resolves.toMatchObject({
    repository: true,
    head: null,
  });
});

it.each([false, true])("uses the exact subdirectory prefix with unborn HEAD %s", async (unborn) => {
  const prefix = " [nested] ü /path\nline/";
  const oid = "a".repeat(40);
  const stdout = `true\n${prefix}\n${unborn ? "" : `${oid}\n`}`;
  const execute = processApi.exec.getMockImplementation()!;
  processApi.exec.mockImplementation(async (command, args: string[]) => {
    if (args.includes("--is-inside-work-tree")) {
      if (unborn) throw Object.assign(new Error("Command failed"), { code: 1, stdout });
      return { stdout, stderr: "" };
    }
    if (args.includes("status")) {
      return { stdout: `## feature\0 M ${prefix}file.txt\0 M outside.txt\0`, stderr: "" };
    }
    if (args.includes("--numstat")) {
      expect(args).toContain("--relative");
      if (unborn && args.includes("HEAD")) throw new Error("No HEAD yet");
      return { stdout: "2\t1\tfile.txt\0", stderr: "" };
    }
    return execute(command, args);
  });
  await expect(hostGitIndex("/repo", false, false)).resolves.toMatchObject({
    repository: true,
    head: unborn ? null : oid,
    files: [expect.objectContaining({ relative: "file.txt", additions: 2, deletions: 1 })],
  });
});

it.each([
  { code: 1, stdout: "false\n", message: "Command failed" },
  { code: 128, stdout: "", message: "fatal: not a git repository" },
])("keeps folders outside a worktree empty", async ({ code, stdout, message }) => {
  processApi.exec.mockRejectedValueOnce(Object.assign(new Error(message), { code, stdout }));
  await expect(hostGitIndex("/repo", false)).resolves.toMatchObject({
    repository: false,
    files: [],
  });
  expect(processApi.exec.mock.calls.some(([, args]) => args.includes("status"))).toBe(false);
});

it("skips untracked binary files containing NUL bytes when counting added lines", async () => {
  const repo = await mkdtemp(join(tmpdir(), "bycoda-untracked-binary-"));
  try {
    await writeFile(join(repo, "notes.txt"), "one\ntwo\nthree\n");
    await writeFile(
      join(repo, "shot.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0x0a, 0x0a]),
    );
    const execute = processApi.exec.getMockImplementation()!;
    processApi.exec.mockImplementation(async (command, args: string[]) => {
      if (args.includes("status")) {
        return { stdout: "## main\0?? notes.txt\0?? shot.png\0", stderr: "" };
      }
      if (args.includes("--numstat")) {
        return { stdout: "", stderr: "" };
      }
      return execute(command, args);
    });
    const index = await hostGitIndex(repo, false, false);
    expect(index.additions).toBe(3);
    expect(index.files).toEqual([
      expect.objectContaining({ relative: "notes.txt", additions: 3 }),
      expect.objectContaining({ relative: "shot.png", additions: 0 }),
    ]);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
