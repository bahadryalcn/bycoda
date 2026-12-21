import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { withHostGitMutation } from "../git/git-mutations";
const api = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("../git/git-exec-pool", () => ({ hostGitExec: { exec: api.exec } }));
vi.mock("../git/git-conflicts", () => ({
  hostUnmerged: async () => [],
  hostOperationState: async () => null,
  unmergedMessage: () => "conflict",
}));
import {
  hostGitIndex,
  indexHostFiles,
  invalidateHostFilePaths,
  invalidateHostGitIndex,
  listAllHostFiles,
  parseHostBranchStatus,
} from "./workspace";

const roots: string[] = [];
afterEach(async () => {
  invalidateHostFilePaths();
  invalidateHostGitIndex();
  vi.restoreAllMocks();
  api.exec.mockReset();
  for (const root of roots.splice(0)) {
    if (!resolve(root).startsWith(resolve(tmpdir(), "bycoda-cache-")))
      throw new Error("Unexpected fixture root");
    await rm(root, { recursive: true, force: true });
  }
});
async function repo() {
  const root = await mkdtemp(join(tmpdir(), "bycoda-cache-"));
  roots.push(root);
  await mkdir(join(root, ".git"));
  await writeFile(join(root, ".git/index"), "index");
  await writeFile(join(root, "a.txt"), "one\n");
  return root;
}
function gitReplies() {
  api.exec.mockImplementation(async (_file: string, args: string[]) => {
    const command = args.find((arg) =>
      ["rev-parse", "symbolic-ref", "status", "diff", "ls-files"].includes(arg),
    );
    const stdout =
      command === "status"
        ? "## main\0 M a.txt\0"
        : command === "diff"
          ? "1\t0\ta.txt\0"
          : command === "symbolic-ref"
            ? "main\n"
            : args.includes("--is-inside-work-tree")
              ? `true\n\n${"a".repeat(40)}\n`
              : args.includes("--verify")
                ? "head\n"
                : command === "ls-files" && args.includes("--others")
                  ? "H a.txt\0"
                  : "";
    return { stdout, stderr: "" };
  });
}
const diffCalls = () => api.exec.mock.calls.filter(([, args]) => args.includes("--numstat")).length;

it.each([
  ["main...origin/main [ahead 3, behind 2]", "main", "origin/main", 3, 2],
  ["No commits yet on feature/ü", "feature/ü", "", 0, 0],
  ["Initial commit on main", "main", "", 0, 0],
  ["HEAD (no branch)", "", "", 0, 0],
  ["main...origin/main [gone]", "main", "origin/main", 0, 0],
])("reads porcelain branch metadata: %s", (header, branch, upstream, ahead, behind) => {
  const status = " M a\nline.txt\0";
  expect(parseHostBranchStatus(`## ${header}\0${status}`)).toEqual({
    branch,
    upstream,
    ahead,
    behind,
    status,
  });
});

it("reuses metadata-validated numstat past 5s but refreshes after worktree/index edits", async () => {
  const root = await repo();
  let now = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  gitReplies();
  await hostGitIndex(root, false);
  now += 10_000;
  await hostGitIndex(root, false);
  expect(diffCalls()).toBe(1);
  await writeFile(join(root, "a.txt"), "one\ntwo\n");
  await hostGitIndex(root, false);
  expect(diffCalls()).toBe(2);
  await writeFile(join(root, ".git/index"), "another-index");
  await hostGitIndex(root, false);
  expect(diffCalls()).toBe(3);
});

it("skips numstat diff for clean, untracked-only, conflict-only, and outside-prefix statuses", async () => {
  const root = await repo();
  for (const [status, prefix] of [
    ["## main\0", ""],
    ["## main\0?? new.txt\0", ""],
    ["## main\0UU conflict.txt\0", ""],
    ["## main\0 M other/file.txt\0", "sub/"],
  ] as const) {
    api.exec.mockReset();
    api.exec.mockImplementation(async (_file: string, args: string[]) => {
      if (args.includes("--is-inside-work-tree"))
        return { stdout: `true\n${prefix}\n${"a".repeat(40)}\n`, stderr: "" };
      if (args.includes("status")) return { stdout: status, stderr: "" };
      return { stdout: "", stderr: "" };
    });
    await hostGitIndex(root, false, false);
    expect(diffCalls()).toBe(0);
  }
});

it("narrows small tracked change sets without counting a rename as a new file", async () => {
  const root = await repo();
  await writeFile(join(root, "new.txt"), "one\n");
  api.exec.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes("--is-inside-work-tree"))
      return { stdout: `true\n\n${"a".repeat(40)}\n`, stderr: "" };
    if (args.includes("status"))
      return { stdout: "## main\0 M a.txt\0R  new.txt\0old.txt\0", stderr: "" };
    if (args.includes("--numstat")) return { stdout: "1\t0\ta.txt\0", stderr: "" };
    return { stdout: "", stderr: "" };
  });
  await hostGitIndex(root, false, false);
  const diffArgs = api.exec.mock.calls.find(([, args]) => args.includes("--numstat"))?.[1] as
    | string[]
    | undefined;
  expect(diffArgs).not.toContain("--no-renames");
  expect(diffArgs?.slice(diffArgs.indexOf("--") + 1)).toEqual(["a.txt", "new.txt", "old.txt"]);
});

it("preserves an unrelated in-flight Git read on scoped invalidation", async () => {
  const a = await repo(),
    b = await repo();
  gitReplies();
  const first = hostGitIndex(b, false);
  invalidateHostGitIndex(a);
  expect(hostGitIndex(b, false)).toBe(first);
  await first;
});

it("invalidates sibling worktree refs while retaining a known unrelated repository flight", async () => {
  const a = await repo(),
    unrelated = await repo();
  const b = await mkdtemp(join(tmpdir(), "bycoda-cache-"));
  roots.push(b);
  const gitDir = join(a, ".git/worktrees/linked");
  await mkdir(gitDir, { recursive: true });
  await writeFile(join(gitDir, "commondir"), "../..");
  await writeFile(join(gitDir, "index"), "linked-index");
  await writeFile(join(b, ".git"), `gitdir: ${gitDir}`);
  await writeFile(join(b, "a.txt"), "one\n");
  gitReplies();
  const respond = api.exec.getMockImplementation()!;
  let release!: (value: { stdout: string; stderr: string }) => void;
  const held = new Promise<{ stdout: string; stderr: string }>((done) => {
    release = done;
  });
  api.exec.mockImplementation((file: string, args: string[], options: { cwd: string }) =>
    args.includes("status") ? held : respond(file, args, options),
  );
  const linked = hostGitIndex(b, false),
    other = hostGitIndex(unrelated, false);
  await vi.waitFor(() =>
    expect(api.exec.mock.calls.filter(([, args]) => args.includes("status"))).toHaveLength(2),
  );
  let refreshed!: Promise<unknown>;
  await withHostGitMutation(a, async () => {
    invalidateHostGitIndex(a);
    refreshed = hostGitIndex(b, false);
    expect(refreshed).not.toBe(linked);
    expect(hostGitIndex(unrelated, false)).toBe(other);
  });
  release({ stdout: "## main\0 M a.txt\0", stderr: "" });
  await Promise.all([linked, other, refreshed]);
});

it("conservatively retires an unresolved repository identity during a mutation", async () => {
  const a = await repo(),
    unknown = await repo();
  gitReplies();
  let first!: Promise<unknown>, second!: Promise<unknown>;
  await withHostGitMutation(a, async () => {
    first = hostGitIndex(unknown, false);
    invalidateHostGitIndex(a);
    second = hostGitIndex(unknown, false);
    expect(second).not.toBe(first);
  });
  await Promise.all([first, second]);
});

it("starts the file-list freshness window on completion and keeps another root cached", async () => {
  const a = await repo(),
    b = await repo();
  let now = 1000,
    listing = "H a.txt\0",
    release!: () => void;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  api.exec.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes("--is-inside-work-tree")) return { stdout: "true\n\n", stderr: "" };
    if (args.includes("--stage")) return { stdout: "", stderr: "" };
    if (args.includes("--show-prefix")) return { stdout: "", stderr: "" };
    if (args.includes("check-ignore")) throw Object.assign(new Error("No"), { code: 1 });
    await new Promise<void>((done) => {
      release = done;
    });
    return { stdout: listing, stderr: "" };
  });
  const pending = indexHostFiles(b);
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  now = 10_000;
  release();
  expect(await pending).toEqual(["a.txt"]);
  listing = "H a.txt\0H new.txt\0";
  now++;
  invalidateHostFilePaths(a);
  expect(await indexHostFiles(b)).toEqual(["a.txt"]);
});

it("keeps a file list incomplete when Git could not open a folder or lists too many files", async () => {
  const root = await repo();
  let listing = { stdout: "H a.txt\0", stderr: "warning: could not open directory 'docs/'" };
  api.exec.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes("--is-inside-work-tree")) return { stdout: "true\n\n", stderr: "" };
    if (args.includes("check-ignore")) throw Object.assign(new Error("No"), { code: 1 });
    return args.includes("--others") ? listing : { stdout: "", stderr: "" };
  });
  const partial = { paths: ["a.txt"], complete: false };
  expect(await listAllHostFiles(root)).toEqual(partial);
  const calls = api.exec.mock.calls.length;
  expect(await listAllHostFiles(root)).toEqual(partial);
  expect(api.exec).toHaveBeenCalledTimes(calls);

  const files = (count: number) => Array.from({ length: count }, (_, index) => `H ${index}\0`);
  for (const [count, complete] of [
    [20_000, true],
    [20_001, false],
  ] as const) {
    listing = { stdout: files(count).join(""), stderr: "" };
    invalidateHostFilePaths(root);
    const list = await listAllHostFiles(root);
    expect(list.paths).toHaveLength(20_000);
    expect(list.complete).toBe(complete);
  }
});

it.each<[string, object | undefined, boolean]>([
  ["is not ignored", { code: 1 }, true],
  ["is ignored", undefined, false],
  ["could not be checked", { code: 128 }, false],
  ["was checked for too long", { code: null, killed: true }, false],
  ["had its check killed", { code: 1, killed: true }, false],
])("knows whether the list is complete when the folder %s", async (_, failure, complete) => {
  const root = await repo();
  api.exec.mockImplementation(
    async (_file: string, args: string[], options: { timeout: number }) => {
      if (args.includes("check-ignore")) {
        expect(options.timeout).toBe(10_000);
        if (failure) throw Object.assign(new Error("git"), failure);
      }
      const stdout = args.includes("--is-inside-work-tree")
        ? "true\n\n"
        : args.includes("--others")
          ? "H a.txt\0"
          : "";
      return { stdout, stderr: "" };
    },
  );
  expect(await listAllHostFiles(root)).toEqual({ paths: ["a.txt"], complete });
});

it("still lists files when the index listing for gitlinks overflows its buffer", async () => {
  const root = await repo();
  api.exec.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes("check-ignore")) throw Object.assign(new Error("No"), { code: 1 });
    if (args.includes("--stage"))
      throw Object.assign(new RangeError("stdout maxBuffer length exceeded"), {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      });
    if (args.includes("--is-inside-work-tree")) return { stdout: "true\n\n", stderr: "" };
    return { stdout: args.includes("--others") ? "H a.txt\0" : "", stderr: "" };
  });
  expect(await listAllHostFiles(root)).toEqual({ paths: ["a.txt"], complete: false });
});

it("keeps a file list incomplete when Git could not say where the folder is", async () => {
  const root = await repo();
  api.exec.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes("--show-prefix") || args.includes("check-ignore"))
      throw Object.assign(new Error("git"), { code: 1 });
    return { stdout: args.includes("--is-inside-work-tree") ? "true" : "", stderr: "" };
  });
  expect(await listAllHostFiles(root)).toEqual({ paths: [], complete: false });
});

it("skips ignore checks and separate deleted scans for indexHostFiles while keeping listAllHostFiles complete", async () => {
  const root = await repo();
  api.exec.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes("--is-inside-work-tree")) return { stdout: "true\n\n", stderr: "" };
    if (args.includes("check-ignore")) throw Object.assign(new Error("No"), { code: 1 });
    if (args.includes("--others"))
      return { stdout: "H kept.txt\0H gone.txt\0R gone.txt\0? fresh.txt\0", stderr: "" };
    return { stdout: "", stderr: "" };
  });
  expect(await indexHostFiles(root)).toEqual(["kept.txt", "fresh.txt"]);
  expect(api.exec.mock.calls.some(([, args]) => args.includes("check-ignore"))).toBe(false);
  expect(
    api.exec.mock.calls.filter(
      ([, args]) => args.includes("ls-files") && !args.includes("--stage"),
    ),
  ).toHaveLength(1);
  // A subsequent completeness-aware read checks ignore state without falsely assuming complete.
  expect(await listAllHostFiles(root)).toEqual({
    paths: ["kept.txt", "fresh.txt"],
    complete: true,
  });
  expect(api.exec.mock.calls.some(([, args]) => args.includes("check-ignore"))).toBe(true);
});
