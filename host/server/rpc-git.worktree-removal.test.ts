import {
  access,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostGitExec } from "../git/git-exec-pool";
import { DesktopLive } from "../desktop/desktopLive";
import { handleGitRpc } from "./rpc-git";
import type { OwnerRpcRequest } from "./owner-rpc-context";

/** Set in a test: the repository is on another volume, and this runs after the copy. */
const volume = vi.hoisted(() => ({
  afterCopy: undefined as undefined | (() => Promise<void>),
  copied: 0,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: async (...args: Parameters<typeof fs.rename>) => {
      if (volume.afterCopy && String(args[1]).includes("bycoda-worktree-evidence"))
        throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
      return fs.rename(...args);
    },
    cp: async (...args: Parameters<typeof fs.cp>) => {
      await fs.cp(...args);
      volume.copied++;
      await volume.afterCopy?.();
    },
  };
});
afterEach(() => {
  volume.afterCopy = undefined;
  volume.copied = 0;
});

async function fixture(headless?: (path: string, project: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "bycoda-remote-removal-"));
  const cwd = join(root, "main");
  const path = join(root, "worktree");
  const git = (...args: string[]) => hostGitExec.exec("git", args, { cwd, timeout: 10_000 });
  await mkdir(cwd);
  await git("init", "-q");
  await writeFile(join(cwd, "file"), "original");
  await git("add", ".");
  await git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "-qm",
    "base",
  );
  await git("update-ref", "refs/remotes/origin/main", "HEAD");
  await git("worktree", "add", "-qb", "linked", path);
  const startupStates = vi.fn<() => Promise<{ id: string; cwd: string; running?: boolean }[]>>(
    async () => [],
  );
  const runningInWorkspace = vi.fn<() => unknown[]>(() => []);
  let clockOffset = 0;
  /** Paths of the files with unsaved text in the Host's editor draft store. */
  const drafts: string[] = [];
  const live = new DesktopLive(() => Date.now() + clockOffset, false, headless);
  const deps = {
    engine: {
      store: {
        project: async () => ({ cwd }),
        startupStates,
        session: async (id: string) => ({ session: { id } }),
      },
      hasActiveRun: () => false,
      withIdleProject: (_: string, work: () => Promise<unknown>) => work(),
    },
    terminals: {
      runningInWorkspace,
      withWorktreeRemoval: (_: string, work: () => Promise<unknown>) => work(),
    },
    managed: { list: async () => [] },
    desktop: {
      listSnapshotAsync: async () => ({ sessions: [] }),
      live,
    },
    runLeases: { holder: () => undefined },
    editorDrafts: {
      inventory: async () => ({
        drafts: drafts.map((path, index) => ({
          documentId: `doc-${index}`,
          path,
          revision: 1,
          payloadDigest: "0".repeat(64),
          serializedTextDigest: "1".repeat(64),
          baselineDigest: "2".repeat(64),
          bytes: 1,
          updatedAt: 1,
        })),
      }),
    },
  };
  /** Whether the request comes from this computer's own desktop. */
  const caller = { thisComputer: false };
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const request = {
      thisComputer: caller.thisComputer,
      input: { method },
      params: { projectId: "project", path, ...params },
      tokenHash: "owner",
      domainContext: { authorized: async () => true },
    } as unknown as OwnerRpcRequest;
    await handleGitRpc(deps as unknown as Parameters<typeof handleGitRpc>[0], request);
    return request.result as {
      token: string;
      status: string;
      blockers: string[];
      ignoredEntryCount: number;
      ignoredEntryPaths: string[];
      unpushed: number;
      sessionIds: string[];
    };
  };
  const remove = (token: string, params?: Record<string, unknown>) =>
    rpc("git.worktreeRemove", { token, ...params });
  return {
    cwd,
    path,
    git,
    startupStates,
    runningInWorkspace,
    drafts,
    caller,
    live,
    review: (params?: Record<string, unknown>) => rpc("git.worktreeRemovalReview", params),
    remove,
    async removeWithLease(token: string, params?: Record<string, unknown>) {
      const beat = { clientId: "desktop", sessions: [] };
      live.beat(beat);
      const removal = remove(token, params);
      await vi.waitFor(
        () => {
          const job = live.removalLeaseBeat(beat).jobs.find((entry) => entry.path);
          expect(job).toBeDefined();
          live.removalLeaseBeat({
            ...beat,
            removalLeaseReplies: [{ id: job!.id, granted: true, release: false }],
          });
        },
        { timeout: 10_000 },
      );
      return removal;
    },
    expireHeartbeat: (ms = 60_000) => {
      clockOffset += ms;
    },
    close: () => rm(root, { recursive: true, force: true }),
  };
}

it("uses the dedicated Host's verified checkout and repository for a reviewed removal", async () => {
  const verify = vi.fn(async () => {});
  const f = await fixture(verify);
  try {
    const { token } = await f.review();
    const [checkout, repository] = await Promise.all([realpath(f.path), realpath(f.cwd)]);
    await f.remove(token);
    expect(verify).toHaveBeenCalledWith(checkout, repository);
    expect((await f.git("worktree", "list", "--porcelain")).stdout).not.toContain(
      "refs/heads/linked",
    );
  } finally {
    await f.close();
  }
});

it("keeps a stale desktop's native fence on a declared dedicated Host", async () => {
  const verify = vi.fn(async () => {});
  const f = await fixture(verify);
  try {
    f.live.beat({ clientId: "desktop", sessions: [] });
    f.expireHeartbeat();
    const { token } = await f.review();
    await expect(f.remove(token)).rejects.toThrow("Reconnect the execution Host desktop");
    expect(verify).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

const worktreeListed = async (f: Awaited<ReturnType<typeof fixture>>) =>
  (await f.git("worktree", "list", "--porcelain")).stdout.includes("refs/heads/linked");

it("removes a clean worktree without any desktop ever connected", async () => {
  const f = await fixture();
  try {
    // The Host has been up past the grace period, so no desktop is still reconnecting.
    f.expireHeartbeat(3 * 60_000);
    const { token } = await f.review();
    await expect(f.remove(token)).resolves.toMatchObject({ sessionIds: [] });
    expect(await worktreeListed(f)).toBe(false);
  } finally {
    await f.close();
  }
}, 30_000);

it("removes a clean worktree when the desktop left more than two minutes ago", async () => {
  const f = await fixture();
  try {
    f.live.beat({ clientId: "old-desktop", sessions: [] });
    f.expireHeartbeat(3 * 60_000);
    const { token } = await f.review();
    await expect(f.remove(token)).resolves.toMatchObject({ sessionIds: [] });
    expect(await worktreeListed(f)).toBe(false);
  } finally {
    await f.close();
  }
}, 30_000);

it("still refuses without a desktop for a forced, dirty or untracked worktree", async () => {
  const g = await fixture();
  try {
    await writeFile(join(g.path, "untracked"), "x");
    const dirty = await g.review();
    await expect(g.remove(dirty.token)).rejects.toThrow("uncommitted changes");
    await expect(g.remove(dirty.token, { force: true })).rejects.toThrow(
      "Reconnect the execution Host desktop and retry",
    );
    expect(await worktreeListed(g)).toBe(true);
  } finally {
    await g.close();
  }
}, 60_000);

it.each(["stale", "stale alongside a live client"])(
  "preserves the checkout when desktop liveness is %s",
  async (state) => {
    const f = await fixture();
    try {
      f.live.beat({ clientId: "old-desktop", sessions: [] });
      f.expireHeartbeat();
      if (state === "stale alongside a live client")
        f.live.beat({ clientId: "desktop", sessions: [] });
      const { token } = await f.review();
      await expect(f.remove(token)).rejects.toThrow(
        "Reconnect the execution Host desktop and retry",
      );
      expect((await f.git("worktree", "list", "--porcelain")).stdout).toContain(
        "refs/heads/linked",
      );
    } finally {
      await f.close();
    }
  },
  30_000,
);

it("waits for the execution desktop lease and requests release after removal", async () => {
  const f = await fixture();
  try {
    const beat = { clientId: "desktop", sessions: [] };
    f.live.beat(beat);
    const { token } = await f.review();
    const removal = f.remove(token);
    const [job] = await vi.waitFor(
      () => {
        const { jobs } = f.live.removalLeaseBeat(beat);
        expect(jobs).toHaveLength(1);
        return jobs;
      },
      { timeout: 10_000 },
    );
    if (!job) throw new Error("Missing desktop removal job");
    const reply = { id: job.id, granted: true, release: false };
    expect(
      f.live.removalLeaseBeat({ ...beat, clientId: "other", removalLeaseReplies: [reply] }).acked,
    ).toEqual([]);
    expect(f.live.removalLeaseBeat({ ...beat, removalLeaseReplies: [reply] }).acked).toEqual([
      job.id,
    ]);
    await expect(removal).resolves.toMatchObject({ sessionIds: [] });
    expect(f.live.removalLeaseBeat(beat).jobs).toEqual([{ id: job.id, clientId: beat.clientId }]);
  } finally {
    await f.close();
  }
}, 30_000);

it("preserves the checkout when the open desktop never acknowledges the lease", async () => {
  const f = await fixture();
  try {
    const beat = { clientId: "desktop", sessions: [] };
    f.live.beat(beat);
    const { token } = await f.review();
    await expect(f.remove(token)).rejects.toThrow("Cannot verify native terminal usage");
    const [release] = f.live.removalLeaseBeat(beat).jobs;
    expect(release).toMatchObject({ clientId: beat.clientId, path: undefined });
    expect(
      f.live.removalLeaseBeat({
        ...beat,
        removalLeaseReplies: [{ id: release?.id, granted: true, release: false }],
      }).jobs,
    ).toEqual([release]);
    expect((await f.git("worktree", "list", "--porcelain")).stdout).toContain("refs/heads/linked");
  } finally {
    await f.close();
  }
}, 30_000);

it("refuses the main checkout and binds force to hidden, untracked and changed file content", async () => {
  const f = await fixture();
  try {
    await expect(f.review({ path: f.cwd })).rejects.toThrow("Main cannot be removed");
    await f.git("-C", f.path, "config", "status.showUntrackedFiles", "no");
    await f.git("-C", f.path, "update-index", "--assume-unchanged", "file");
    await writeFile(join(f.path, "file"), "hidden change");
    await writeFile(join(f.path, "untracked"), "untracked");
    const review = await f.review();
    expect(review.status).toContain(" M file");
    expect(review.status).toContain("?? untracked");
    await expect(f.remove(review.token)).rejects.toThrow("uncommitted changes");
    await writeFile(join(f.path, "untracked"), "different");
    await expect(f.remove(review.token, { force: true })).rejects.toThrow("Worktree changed");
    const current = await f.review();
    await expect(f.removeWithLease(current.token, { force: true })).resolves.toMatchObject({
      sessionIds: [],
    });
  } finally {
    await f.close();
  }
}, 60_000);

it("checks linked sessions, terminals, unpublished commits and unknown usage", async () => {
  const f = await fixture();
  try {
    const alias = join(f.cwd, "..", "session-alias");
    await symlink(f.path, alias, process.platform === "win32" ? "junction" : "dir");
    f.startupStates.mockResolvedValue([{ id: "linked-session", cwd: alias, running: true }]);
    f.runningInWorkspace.mockReturnValue([{}]);
    const busy = await f.review();
    expect(busy).toMatchObject({
      sessionIds: ["linked-session"],
      hasTerminals: true,
      hasAgents: true,
    });
    await expect(f.remove(busy.token, { force: true })).rejects.toThrow(
      "Stop active terminals and agents",
    );
    f.startupStates.mockRejectedValueOnce(new Error("Usage is unavailable"));
    await expect(f.remove(busy.token)).rejects.toThrow("Usage is unavailable");
    f.startupStates.mockResolvedValue([]);
    f.runningInWorkspace.mockReturnValue([]);
    await f.git(
      "-C",
      f.path,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "commit",
      "--allow-empty",
      "-qm",
      "unpublished",
    );
    const unpublished = await f.review();
    expect(unpublished.unpushed).toBe(1);
    await expect(f.remove(unpublished.token, { force: true })).rejects.toThrow(
      "unpublished commits",
    );
  } finally {
    await f.close();
  }
}, 60_000);

it("leaves both registrations intact when two checkout directories are missing", async () => {
  const f = await fixture();
  try {
    const other = join(f.cwd, "..", "other");
    await f.git("worktree", "add", "-qb", "other", other);
    const review = await f.review();
    await rm(f.path, { recursive: true });
    await rm(other, { recursive: true });
    await expect(f.remove(review.token)).resolves.toMatchObject({ sessionIds: [] });
    const { stdout } = await f.git("worktree", "list", "--porcelain");
    expect(stdout.match(/^worktree /gm)).toHaveLength(3);
    expect(stdout).toContain("branch refs/heads/other");
    expect(stdout).toContain("branch refs/heads/linked");
  } finally {
    await f.close();
  }
}, 60_000);

it("lists ignored local data and requires force even when Git status is clean", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.cwd, ".git", "info", "exclude"), ".env\n");
    await writeFile(join(f.path, ".env"), "fixture");
    const review = await f.review();
    expect(review).toMatchObject({
      status: "",
      ignoredEntryCount: 1,
      ignoredEntryPaths: [".env"],
    });
    await expect(f.remove(review.token)).rejects.toThrow("ignored local files");
    await writeFile(join(f.path, ".env"), "changed");
    await expect(f.remove(review.token, { force: true })).rejects.toThrow("Worktree changed");
    const current = await f.review();
    await expect(f.removeWithLease(current.token, { force: true })).resolves.toMatchObject({
      sessionIds: [],
    });
  } finally {
    await f.close();
  }
}, 60_000);

it.each([
  {
    reply: { granted: false, reason: "editors" },
    message: "Save or close unsaved files",
  },
])("keeps the worktree when the lease returns $message", async ({ reply, message }) => {
  const f = await fixture();
  try {
    const { token } = await f.review();
    const beat = { clientId: "desktop", sessions: [] };
    f.live.beat(beat);
    const removal = f.remove(token);
    const refused = expect(removal).rejects.toThrow(message);
    await vi.waitFor(
      () => {
        const job = f.live.removalLeaseBeat(beat).jobs.find((entry) => entry.path);
        expect(job).toBeDefined();
        f.live.removalLeaseBeat({
          ...beat,
          removalLeaseReplies: [{ id: job!.id, release: false, ...reply }],
        });
      },
      { timeout: 10_000 },
    );
    await refused;
    expect(await worktreeListed(f)).toBe(true);
  } finally {
    await f.close();
  }
});

const branchExists = async (f: Awaited<ReturnType<typeof fixture>>, branch: string) =>
  (await f.git("branch", "--list", branch)).stdout.trim() !== "";

it("keeps the branch by default and deletes a merged branch only on request", async () => {
  const kept = await fixture();
  try {
    kept.expireHeartbeat(3 * 60_000);
    const { token } = await kept.review();
    const result = await kept.remove(token);
    expect(result).not.toHaveProperty("branchNotice");
    expect(await branchExists(kept, "linked")).toBe(true);
  } finally {
    await kept.close();
  }
  const deleted = await fixture();
  try {
    deleted.expireHeartbeat(3 * 60_000);
    const { token } = await deleted.review();
    const result = await deleted.remove(token, { deleteBranch: true });
    expect(result).not.toHaveProperty("branchNotice");
    expect(await worktreeListed(deleted)).toBe(false);
    expect(await branchExists(deleted, "linked")).toBe(false);
  } finally {
    await deleted.close();
  }
}, 60_000);

it("keeps an unmerged branch, reports it and still removes the worktree", async () => {
  const f = await fixture();
  try {
    f.expireHeartbeat(3 * 60_000);
    await writeFile(join(f.path, "work"), "unmerged");
    await hostGitExec.exec("git", ["add", "."], { cwd: f.path, timeout: 10_000 });
    await hostGitExec.exec(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=f@example.com", "commit", "-qm", "work"],
      { cwd: f.path, timeout: 10_000 },
    );
    // Publish the commit so the review allows removal, yet it stays unmerged into HEAD.
    await f.git("update-ref", "refs/remotes/origin/linked", "linked");
    const { token } = await f.review();
    const result = await f.remove(token, { deleteBranch: true });
    expect(result).toMatchObject({ branchNotice: expect.stringContaining("linked") });
    expect(await worktreeListed(f)).toBe(false);
    expect(await branchExists(f, "linked")).toBe(true);
  } finally {
    await f.close();
  }
}, 60_000);

it("blocks removal while the Host holds unsaved editor text inside the worktree", async () => {
  const f = await fixture();
  try {
    f.expireHeartbeat(3 * 60_000);
    // A neighbouring folder with the same prefix is not inside the worktree.
    f.drafts.push(`${f.path}-other/file.ts`);
    const clean = await f.review();
    expect(clean.blockers).toEqual([]);

    f.drafts.push(join(f.path, "src", "file.ts"));
    const review = await f.review();
    expect(review.blockers).toEqual([
      "Save or close unsaved files under this worktree before removing it.",
    ]);
    await expect(f.remove(clean.token)).rejects.toThrow("Save or close unsaved files");
    expect(await worktreeListed(f)).toBe(true);

    f.drafts.length = 0;
    await expect(f.remove((await f.review()).token)).resolves.toMatchObject({ sessionIds: [] });
    expect(await worktreeListed(f)).toBe(false);
  } finally {
    await f.close();
  }
}, 60_000);

it("checks unsaved editor text again inside the desktop lease", async () => {
  const f = await fixture();
  try {
    const beat = { clientId: "desktop", sessions: [] };
    f.live.beat(beat);
    const { token } = await f.review();
    const removal = f.remove(token);
    const refused = expect(removal).rejects.toThrow("Save or close unsaved files");
    await vi.waitFor(
      () => {
        const job = f.live.removalLeaseBeat(beat).jobs.find((entry) => entry.path);
        expect(job).toBeDefined();
        // The desktop's pending text reaches the Host while the lease is being granted.
        f.drafts.push(join(f.path, "late.ts"));
        f.live.removalLeaseBeat({
          ...beat,
          removalLeaseReplies: [{ id: job!.id, granted: true, release: false }],
        });
      },
      { timeout: 10_000 },
    );
    await refused;
    expect(await worktreeListed(f)).toBe(true);
  } finally {
    await f.close();
  }
}, 30_000);

it.each(["ignored", "untracked"])(
  "keeps an %s temp folder in the repository's evidence archive",
  async (kind) => {
    const f = await fixture();
    try {
      await mkdir(join(f.path, "temp", "verification"), { recursive: true });
      if (kind === "ignored") await writeFile(join(f.cwd, ".git", "info", "exclude"), "temp/\n");
      await writeFile(join(f.path, "temp", "verification", "evidence.txt"), "retained evidence");
      const review = await f.review();
      await f.removeWithLease(review.token, { force: true });
      expect(await worktreeListed(f)).toBe(false);
      await expect(access(f.path)).rejects.toThrow();
      const archive = join(f.cwd, ".git", "bycoda-worktree-evidence");
      const kept = await readdir(archive);
      expect(kept).toHaveLength(1);
      expect(await readFile(join(archive, kept[0], "verification", "evidence.txt"), "utf8")).toBe(
        "retained evidence",
      );
    } finally {
      await f.close();
    }
  },
  60_000,
);

it("removes nothing when the temp folder cannot be archived", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.cwd, ".git", "info", "exclude"), "temp/\n");
    await mkdir(join(f.path, "temp"));
    await writeFile(join(f.path, "temp", "evidence.txt"), "retained evidence");
    await writeFile(join(f.cwd, ".git", "bycoda-worktree-evidence"), "not a folder");
    const review = await f.review();
    await expect(f.removeWithLease(review.token, { force: true })).rejects.toThrow();
    expect(await worktreeListed(f)).toBe(true);
    expect(await readFile(join(f.path, "temp", "evidence.txt"), "utf8")).toBe("retained evidence");
  } finally {
    await f.close();
  }
}, 60_000);

it("restores the moved temp folder when git worktree remove fails on the surviving worktree", async () => {
  const f = await fixture();
  const realExec = hostGitExec.exec.bind(hostGitExec);
  const execSpy = vi.spyOn(hostGitExec, "exec").mockImplementation(async (file, args, options) => {
    if (file === "git" && args.includes("worktree") && args.includes("remove")) {
      throw new Error("git worktree remove failed (locked)");
    }
    return realExec(file, args, options);
  });
  try {
    await writeFile(join(f.cwd, ".git", "info", "exclude"), "temp/\n");
    await mkdir(join(f.path, "temp", "verification"), { recursive: true });
    await writeFile(join(f.path, "temp", "verification", "evidence.txt"), "retained evidence");
    const review = await f.review();
    await expect(f.removeWithLease(review.token, { force: true })).rejects.toThrow(
      "git worktree remove failed (locked)",
    );
    expect(await worktreeListed(f)).toBe(true);
    expect(await readFile(join(f.path, "temp", "verification", "evidence.txt"), "utf8")).toBe(
      "retained evidence",
    );
    const archive = join(f.cwd, ".git", "bycoda-worktree-evidence");
    expect(await readdir(archive)).toEqual([]);
  } finally {
    execSpy.mockRestore();
    await f.close();
  }
}, 60_000);

it("preserves both copies and reports the common-dir-relative archive when temp is recreated before git remove fails", async () => {
  const f = await fixture();
  const realExec = hostGitExec.exec.bind(hostGitExec);
  const execSpy = vi.spyOn(hostGitExec, "exec").mockImplementation(async (file, args, options) => {
    if (file === "git" && args.includes("worktree") && args.includes("remove")) {
      await mkdir(join(f.path, "temp"), { recursive: true });
      await writeFile(join(f.path, "temp", "replacement.txt"), "new temp data");
      throw new Error("git worktree remove failed (busy)");
    }
    return realExec(file, args, options);
  });
  try {
    await writeFile(join(f.cwd, ".git", "info", "exclude"), "temp/\n");
    await mkdir(join(f.path, "temp"));
    await writeFile(join(f.path, "temp", "evidence.txt"), "retained evidence");
    const review = await f.review();
    let thrown: unknown;
    try {
      await f.removeWithLease(review.token, { force: true });
    } catch (error) {
      thrown = error;
    }
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    expect(message).toContain("git worktree remove failed (busy)");
    const match = /bycoda-worktree-evidence\/([0-9a-f-]+)/i.exec(message);
    expect(match).not.toBeNull();
    // Replacement temp stays intact.
    expect(await readFile(join(f.path, "temp", "replacement.txt"), "utf8")).toBe("new temp data");
    // Archived original stays intact at the reported common-dir-relative location.
    const archivedFile = join(f.cwd, ".git", "bycoda-worktree-evidence", match![1], "evidence.txt");
    expect(await readFile(archivedFile, "utf8")).toBe("retained evidence");
  } finally {
    execSpy.mockRestore();
    await f.close();
  }
}, 60_000);

it("preserves the archive and reports its location when the worktree path is removed before git remove fails", async () => {
  const f = await fixture();
  const realExec = hostGitExec.exec.bind(hostGitExec);
  const execSpy = vi.spyOn(hostGitExec, "exec").mockImplementation(async (file, args, options) => {
    if (file === "git" && args.includes("worktree") && args.includes("remove")) {
      await rm(f.path, { recursive: true, force: true });
      throw new Error("git worktree remove partially removed checkout");
    }
    return realExec(file, args, options);
  });
  try {
    await writeFile(join(f.cwd, ".git", "info", "exclude"), "temp/\n");
    await mkdir(join(f.path, "temp"));
    await writeFile(join(f.path, "temp", "evidence.txt"), "retained evidence");
    const review = await f.review();
    let thrown: unknown;
    try {
      await f.removeWithLease(review.token, { force: true });
    } catch (error) {
      thrown = error;
    }
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    expect(message).toContain("git worktree remove partially removed checkout");
    const match = /bycoda-worktree-evidence\/([0-9a-f-]+)/i.exec(message);
    expect(match).not.toBeNull();
    const archivedFile = join(f.cwd, ".git", "bycoda-worktree-evidence", match![1], "evidence.txt");
    expect(await readFile(archivedFile, "utf8")).toBe("retained evidence");
  } finally {
    execSpy.mockRestore();
    await f.close();
  }
}, 60_000);

describe("archiving temp on another volume", () => {
  const cases = process.platform === "win32" ? ["plain", "dependency junction"] : ["plain"];
  const prepare = async (kind: string) => {
    const f = await fixture();
    await writeFile(join(f.cwd, ".git", "info", "exclude"), "temp/\nnode_modules\n");
    await mkdir(join(f.path, "temp"));
    await writeFile(join(f.path, "temp", "evidence.txt"), "retained evidence");
    const target = await mkdtemp(join(tmpdir(), "bycoda-junction-target-"));
    if (kind !== "plain") await symlink(target, join(f.path, "node_modules"), "junction");
    const archive = join(f.cwd, ".git", "bycoda-worktree-evidence");
    const close = async () => {
      await rm(target, { recursive: true, force: true });
      await f.close();
    };
    return { f, archive, close };
  };

  it.each(cases)(
    "removes the worktree after an undisturbed copy (%s)",
    async (kind) => {
      const { f, archive, close } = await prepare(kind);
      try {
        volume.afterCopy = async () => {};
        const { token } = await f.review();
        await f.removeWithLease(token, { force: true });
        expect(volume.copied).toBe(1);
        expect(await worktreeListed(f)).toBe(false);
        const [kept] = await readdir(archive);
        expect(await readFile(join(archive, kept, "evidence.txt"), "utf8")).toBe(
          "retained evidence",
        );
      } finally {
        await close();
      }
    },
    60_000,
  );

  it.each(
    cases.flatMap((kind) =>
      ["tracked file", "temp log", "terminal", "lost lease"].map((change) => [change, kind]),
    ),
  )(
    "removes nothing when the copy meets a %s (%s)",
    async (change, kind) => {
      const { f, archive, close } = await prepare(kind);
      try {
        volume.afterCopy = async () => {
          if (change === "tracked file") await writeFile(join(f.path, "file"), "edited meanwhile");
          if (change === "temp log") await writeFile(join(f.path, "temp", "late.log"), "late");
          if (change === "terminal") f.runningInWorkspace.mockReturnValue([{}]);
          if (change === "lost lease") f.live.beat({ clientId: "second-desktop", sessions: [] });
        };
        const { token } = await f.review();
        await expect(f.removeWithLease(token, { force: true })).rejects.toThrow();
        expect(volume.copied).toBe(1);
        expect(await worktreeListed(f)).toBe(true);
        if (change === "tracked file")
          expect(await readFile(join(f.path, "file"), "utf8")).toBe("edited meanwhile");
        expect(await readFile(join(f.path, "temp", "evidence.txt"), "utf8")).toBe(
          "retained evidence",
        );
        // The partial copy is not kept as evidence.
        expect(await readdir(archive)).toEqual([]);
      } finally {
        await close();
      }
    },
    60_000,
  );
});

describe("the owner's own removal on this computer", () => {
  const local = async () => {
    const f = await fixture();
    f.caller.thisComputer = true;
    return f;
  };
  const commit = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.git(
      "-C",
      f.path,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "commit",
      "--allow-empty",
      "-qm",
      "unpublished",
    );
  const branches = async (f: Awaited<ReturnType<typeof fixture>>) =>
    (await f.git("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads")).stdout;

  it.each(["with a remote", "without a remote"])(
    "keeps unpushed commits on their branch %s",
    async (remote) => {
      const f = await local();
      try {
        await commit(f);
        if (remote === "without a remote")
          await f.git("update-ref", "-d", "refs/remotes/origin/main");
        const head = (await f.git("-C", f.path, "rev-parse", "HEAD")).stdout.trim();
        const { token, unpushed } = await f.review();
        expect(unpushed).toBeGreaterThan(0);
        await expect(f.removeWithLease(token, { force: true })).resolves.toMatchObject({
          sessionIds: [],
        });
        expect(await worktreeListed(f)).toBe(false);
        await expect(access(f.path)).rejects.toThrow();
        expect(await branches(f)).toContain(`refs/heads/linked ${head}`);
      } finally {
        await f.close();
      }
    },
    60_000,
  );

  it("refuses unpushed commits when their branch is deleted too, or on a detached HEAD", async () => {
    const f = await local();
    try {
      await commit(f);
      const attached = await f.review();
      await expect(f.remove(attached.token, { force: true, deleteBranch: true })).rejects.toThrow(
        "unpublished commits",
      );
      await f.git("-C", f.path, "checkout", "-q", "--detach");
      await commit(f);
      const detached = await f.review();
      await expect(f.remove(detached.token, { force: true })).rejects.toThrow(
        "unpublished commits",
      );
      await access(f.path);
    } finally {
      await f.close();
    }
  }, 60_000);

  it("refuses a commit made after the review", async () => {
    const f = await local();
    try {
      await commit(f);
      const { token } = await f.review();
      await commit(f);
      await expect(f.remove(token, { force: true })).rejects.toThrow("Worktree changed");
      expect(await worktreeListed(f)).toBe(true);
    } finally {
      await f.close();
    }
  }, 60_000);

  it("prunes only the missing worktree it was asked for and keeps its branch", async () => {
    const f = await local();
    try {
      const other = join(f.cwd, "..", "other");
      await f.git("worktree", "add", "-qb", "other", other);
      await commit(f);
      const before = await branches(f);
      await rm(f.path, { recursive: true });
      await rm(other, { recursive: true });
      const { token } = await f.review();
      await expect(f.removeWithLease(token, { force: true })).resolves.toMatchObject({
        sessionIds: [],
      });
      const { stdout } = await f.git("worktree", "list", "--porcelain");
      expect(stdout).not.toContain("refs/heads/linked");
      expect(stdout).toContain("refs/heads/other");
      expect(await branches(f)).toBe(before);
    } finally {
      await f.close();
    }
  }, 60_000);

  it("removes nothing when the missing folder came back after the review", async () => {
    const f = await local();
    const aside = join(f.cwd, "..", "aside");
    try {
      await rename(f.path, aside);
      const { token } = await f.review();
      await rename(aside, f.path);
      await expect(f.remove(token, { force: true })).rejects.toThrow("Worktree changed");
      expect(await worktreeListed(f)).toBe(true);
      expect(await readFile(join(f.path, "file"), "utf8")).toBe("original");
    } finally {
      await f.close();
    }
  }, 60_000);

  it("does not prune a missing worktree that is detached, locked, edited or losing its branch", async () => {
    const f = await local();
    try {
      await commit(f);
      await rm(f.path, { recursive: true });
      const unpushed = await f.review();
      await expect(f.remove(unpushed.token, { force: true, deleteBranch: true })).rejects.toThrow(
        "unpublished commits",
      );
      f.drafts.push(join(f.path, "file"));
      const edited = await f.review();
      await expect(f.remove(edited.token, { force: true })).rejects.toThrow("unsaved");
      f.drafts.length = 0;
      await f.git("worktree", "lock", f.path);
      await expect(f.review()).rejects.toThrow("locked");
      await f.git("worktree", "unlock", f.path);
      expect(await worktreeListed(f)).toBe(true);

      const other = join(f.cwd, "..", "other");
      await f.git("worktree", "add", "-q", "--detach", other);
      await rm(other, { recursive: true });
      await expect(f.review({ path: other })).rejects.toThrow("missing");
      const { stdout } = await f.git("worktree", "list", "--porcelain");
      expect(stdout).toContain("detached");
    } finally {
      await f.close();
    }
  }, 60_000);

  it("does not prune when the parent folder is gone too, as on an unmounted disk", async () => {
    const f = await local();
    try {
      const other = join(f.cwd, "..", "disk", "other");
      await f.git("worktree", "add", "-qb", "other", other);
      await rm(join(f.cwd, "..", "disk"), { recursive: true });
      await expect(f.review({ path: other })).rejects.toThrow("missing");
      expect((await f.git("worktree", "list", "--porcelain")).stdout).toContain("refs/heads/other");
    } finally {
      await f.close();
    }
  }, 60_000);

  it("still refuses ignored files in a removal that was not forced", async () => {
    const f = await local();
    try {
      await writeFile(join(f.cwd, ".git", "info", "exclude"), ".env\n");
      await writeFile(join(f.path, ".env"), "fixture");
      const { token } = await f.review();
      await expect(f.remove(token)).rejects.toThrow("ignored local files");
    } finally {
      await f.close();
    }
  }, 60_000);

  it("refuses a missing worktree for every other caller", async () => {
    const f = await fixture();
    try {
      await rm(f.path, { recursive: true });
      await expect(f.review()).rejects.toThrow("The worktree directory is missing.");
      expect(await worktreeListed(f)).toBe(true);
    } finally {
      await f.close();
    }
  }, 60_000);
});

const windows = process.platform === "win32";

it.skipIf(!windows)(
  "detaches a dependency junction before removal and leaves its target intact",
  async () => {
    const f = await fixture();
    const target = await mkdtemp(join(tmpdir(), "bycoda-junction-target-"));
    try {
      await writeFile(join(target, "package.txt"), "keep");
      await mkdir(join(target, "nested"));
      await writeFile(join(target, "nested", "deep.txt"), "keep too");
      await writeFile(join(f.cwd, ".git", "info", "exclude"), "node_modules\n");
      await symlink(target, join(f.path, "node_modules"), "junction");
      const review = await f.review();
      expect(review.blockers).toEqual([]);
      await expect(f.removeWithLease(review.token, { force: true })).resolves.toMatchObject({
        sessionIds: [],
      });
      expect(await worktreeListed(f)).toBe(false);
      await expect(access(f.path)).rejects.toThrow();
      expect(await readFile(join(target, "package.txt"), "utf8")).toBe("keep");
      expect(await readFile(join(target, "nested", "deep.txt"), "utf8")).toBe("keep too");
    } finally {
      await rm(target, { recursive: true, force: true });
      await f.close();
    }
  },
  60_000,
);

it.skipIf(!windows)(
  "still refuses a link that is not a dependency junction",
  async () => {
    const f = await fixture();
    const target = await mkdtemp(join(tmpdir(), "bycoda-junction-target-"));
    try {
      await writeFile(join(target, "outside.txt"), "keep");
      await symlink(target, join(f.path, "outside-link"), "junction");
      const review = await f.review();
      expect(review.blockers).toContain("Reparse points require junction-safe managed cleanup.");
      await expect(f.remove(review.token, { force: true })).rejects.toThrow("Reparse points");
      expect(await worktreeListed(f)).toBe(true);
      expect(await readFile(join(target, "outside.txt"), "utf8")).toBe("keep");
    } finally {
      await rm(target, { recursive: true, force: true });
      await f.close();
    }
  },
  60_000,
);
