import { afterEach, expect, it, vi } from "vitest";
import { HostStore } from "./store";
import * as processExecution from "../src/shared/lib/processExecution.node";
import { execFileSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  createExecutionActivityReservations,
  createWorkspaceRemovalService,
  guardedRemoveWorkspace,
  retentionSourceClean,
} from "./workspace-cleanup";
import { inventoryWorkspaceLinks } from "./workspaces/workspace-cleanup-paths";
import type {
  ManagedWorkspace,
  WorkspaceOperation,
  WorkspaceRemovalOperation,
} from "./workspaces/workspace-contracts";
import type { WorkspaceCleanupDependencies, WorkspaceRemovalJournal } from "./workspace-cleanup";

const roots: string[] = [];

it("rejects dirty and ignored private inputs before retention planning", async () => {
  const s = await setup();
  expect(await retentionSourceClean(s.path)).toBe(true);
  writeFileSync(join(s.path, "source.txt"), "changed");
  expect(await retentionSourceClean(s.path)).toBe(false);
  writeFileSync(join(s.path, "source.txt"), "initial");
  writeFileSync(
    join(s.path, ".gitignore"),
    "/temp/\n/node_modules\n/dist/\n/target/\n/.vite/\n/*.tsbuildinfo\n/private.bin\n/.env\n",
  );
  git(s.path, "add", ".gitignore");
  git(s.path, "commit", "-q", "-m", "ignore build outputs and private inputs");
  mkdirSync(join(s.path, "dist"));
  writeFileSync(join(s.path, "dist", "bundle.js"), "built");
  mkdirSync(join(s.path, "target"));
  writeFileSync(join(s.path, "target", "artifact"), "rust");
  mkdirSync(join(s.path, ".vite"));
  writeFileSync(join(s.path, ".vite", "deps.json"), "{}");
  writeFileSync(join(s.path, "tsconfig.tsbuildinfo"), "{}");
  expect(await retentionSourceClean(s.path)).toBe(true);
  writeFileSync(join(s.path, "private.bin"), Buffer.alloc(1024 * 1024));
  expect(await retentionSourceClean(s.path)).toBe(false);
  rmSync(join(s.path, "private.bin"));
  writeFileSync(join(s.path, ".env"), "SECRET=1\n");
  expect(await retentionSourceClean(s.path)).toBe(false);
});

it("hashes large clean content in a worker without blocking timers", async () => {
  const s = await setup();
  const bytes = Buffer.alloc(64 * 1024 * 1024, 42);
  writeFileSync(join(s.path, "large.bin"), bytes);
  const expected = createHash("sha256")
    .update("head")
    .update("branch")
    .update("")
    .update("large.bin\0")
    .update(bytes)
    .digest("hex");
  const worker = new Worker(new URL("./workspace-cleanup-worker.mjs", import.meta.url), {
    workerData: {
      path: s.path,
      files: ["large.bin"],
      ignored: [],
      index: join(s.root, "missing-index"),
      head: "head",
      branch: "branch",
      status: "",
      detachedLinks: [],
    },
  });
  let ticked = false;
  const timer = setTimeout(() => {
    ticked = true;
  }, 0);
  try {
    const result = await new Promise<{ fingerprint: string }>((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    expect(ticked).toBe(true);
    expect(result.fingerprint).toBe(expected);
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
});

it("fingerprints ignored outputs by metadata so large build folders do not stall cleanup previews", async () => {
  const s = await setup();
  mkdirSync(join(s.path, "build"));
  const output = join(s.path, "build", "bundle.bin");
  writeFileSync(output, Buffer.alloc(1024, 1));
  // A whole-second timestamp survives utimes exactly on every filesystem.
  const mtime = new Date("2026-01-01T00:00:00Z");
  utimesSync(output, mtime, mtime);
  const fingerprint = async () => {
    const worker = new Worker(new URL("./workspace-cleanup-worker.mjs", import.meta.url), {
      workerData: {
        path: s.path,
        files: [],
        ignored: ["build/"],
        index: join(s.root, "missing-index"),
        head: "head",
        branch: "branch",
        status: "",
        detachedLinks: [],
      },
    });
    try {
      return await new Promise<{ fingerprint?: string; error?: string }>((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
      });
    } finally {
      await worker.terminate();
    }
  };
  const before = await fingerprint();
  expect(before.error).toBeUndefined();
  // Same size and timestamp: metadata matches, so the bytes are not read again.
  writeFileSync(output, Buffer.alloc(1024, 2));
  utimesSync(output, mtime, mtime);
  expect((await fingerprint()).fingerprint).toBe(before.fingerprint);
  // Any rewrite that moves size or timestamp is a change the removal must re-preview.
  utimesSync(output, mtime, new Date(mtime.getTime() + 5_000));
  expect((await fingerprint()).fingerprint).not.toBe(before.fingerprint);
});

it("retains revoked removal's original failure and durable blocked ledger without restarting filesystem work", async () => {
  const s = await setup();
  const path = join(s.root, "authority.db");
  const store = new HostStore(path);
  await store.ready;
  await store.insertManagedWorkspace(s.workspace);
  let allowed = true;
  const failure = new Error("request revoked before filesystem effect");
  const update = s.deps.registry.update.bind(s.deps.registry);
  const save = s.deps.registry.saveOperation.bind(s.deps.registry);
  const service = createWorkspaceRemovalService({
    ...s.deps,
    registry: {
      ...s.deps.registry,
      update: async (request) => {
        await store.db.checkAuthorization();
        const result = await update(request);
        await store.updateManagedWorkspace(result, request.expectedRevision);
        return result;
      },
      saveOperation: async (op, phase) => {
        await store.saveWorkspaceOperation(op, phase);
        await save(op, phase);
      },
    },
    assertAuthorized: async () => {
      allowed = false;
      throw failure;
    },
    recoveryBookkeeping: (work) => store.db.runRecoveryBookkeeping(work),
  });
  try {
    const plan = await service.plan({
      workspaceId: s.workspace.id,
      expectedRevision: s.workspace.revision,
    });
    await expect(
      store.db.withAuthorization(
        async () => allowed,
        () =>
          service.apply(
            {
              workspaceId: s.workspace.id,
              expectedRevision: s.workspace.revision,
              planToken: plan.token,
              idempotencyKey: "revoked",
            },
            { ownerId: "owner", authorizationId: "trusted" },
          ),
      ),
    ).rejects.toBe(failure);
    expect(readFileSync(join(s.path, "source.txt"), "utf8")).toBe("initial");
    expect((await store.managedWorkspace(s.workspace.id))?.directoryState).toBe("blocked");
  } finally {
    await store.close();
  }
  const reopened = new HostStore(path);
  try {
    await reopened.ready;
    expect((await reopened.workspaceOperations(s.workspace.id))[0]).toMatchObject({
      phase: "blocked",
      error: { message: failure.message },
    });
  } finally {
    await reopened.close();
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}, 120_000);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
async function setup(linkedAncestor = false) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "workspace-cleanup-")));
  roots.push(root);
  const parent = join(root, "parent");
  mkdirSync(parent);
  const ancestor = linkedAncestor ? join(root, "alias") : parent;
  if (linkedAncestor)
    symlinkSync(parent, ancestor, process.platform === "win32" ? "junction" : "dir");
  const project = join(ancestor, "project"),
    managedRoot = join(ancestor, "worktrees"),
    path = join(managedRoot, "wt-test"),
    archiveRoot = join(root, "recovery");
  mkdirSync(project);
  mkdirSync(managedRoot);
  git(project, "init", "-q");
  git(project, "checkout", "-q", "-b", "main");
  git(project, "config", "user.name", "Test");
  git(project, "config", "user.email", "test@example.test");
  writeFileSync(join(project, ".gitignore"), "/temp/\n/node_modules\n");
  writeFileSync(join(project, "source.txt"), "initial");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "initial");
  git(project, "worktree", "add", "-q", "-b", "by/test", path, "HEAD");
  let workspace: ManagedWorkspace = {
    id: "workspace",
    repositoryId: join(project, ".git"),
    projectId: "project",
    environmentId: "local",
    owner: { kind: "task", id: "owner" },
    path,
    branchRef: "refs/heads/by/test",
    baseRef: "refs/heads/main",
    baseCommit: git(project, "rev-parse", "HEAD"),
    targetBranchRef: "refs/heads/main",
    state: "finished",
    directoryState: "present",
    revision: 1,
    lastActivityAt: 1,
    finishedAt: 1,
    pinned: false,
  };
  const operations = new Map<string, WorkspaceOperation>();
  const registry: WorkspaceCleanupDependencies["registry"] = {
    async get() {
      return structuredClone(workspace);
    },
    async update(request) {
      expect(request.expectedRevision).toBe(workspace.revision);
      workspace = { ...workspace, ...request.changes, revision: workspace.revision + 1 };
      return structuredClone(workspace);
    },
    async saveOperation(op, expected) {
      expect(operations.get(op.id)?.phase ?? null).toBe(expected);
      operations.set(op.id, structuredClone(op));
    },
    async getOperation(id) {
      return structuredClone(operations.get(id) ?? null);
    },
    async findOperation(request) {
      return structuredClone(
        [...operations.values()].find(
          (op) =>
            op.workspaceId === request.workspaceId &&
            op.kind === request.kind &&
            op.idempotencyKey === request.idempotencyKey,
        ) ?? null,
      );
    },
    async listOperations() {
      return structuredClone([...operations.values()]);
    },
  };
  let probe: Parameters<typeof createExecutionActivityReservations>[0]["probe"] = async () => [];
  const reservations = createExecutionActivityReservations({
    get: async () => workspace,
    probe: async (input) => probe(input),
    pending: async (id, except) =>
      [...operations.values()].some(
        (op) => op.workspaceId === id && op.id !== except && op.phase !== "complete",
      ),
  });
  const deps: WorkspaceCleanupDependencies = {
    withRemovalLease: async (_path, run, resolveProject) => {
      expect(await resolveProject()).toBe(project);
      return run(() => {});
    },
    registry,
    reservations,
    location: async () => ({ projectCwd: project, managedRoot, archiveRoot }),
    retentionEligible: async (w) => !w.pinned && w.state === "finished",
    authorize: async (owner) => owner.ownerId === "owner" && owner.authorizationId === "trusted",
    storageStatus: async () => {
      throw new Error("unused");
    },
  };
  const service = createWorkspaceRemovalService(deps);
  const plan = () =>
    service.plan({ workspaceId: workspace.id, expectedRevision: workspace.revision });
  const apply = async (
    authority: { ownerId: string; authorizationId: string } | { kind: "retentionScheduler" } = {
      ownerId: "owner",
      authorizationId: "trusted",
    },
  ) => {
    const p = await plan();
    return service.apply(
      {
        workspaceId: workspace.id,
        expectedRevision: workspace.revision,
        idempotencyKey: "cleanup",
        planToken: p.token,
      },
      authority,
    );
  };
  return {
    root,
    project,
    path,
    managedRoot,
    archiveRoot,
    service,
    plan,
    apply,
    reservations,
    operations,
    deps,
    get workspace() {
      return workspace;
    },
    setWorkspace: (changes: Partial<ManagedWorkspace>) => {
      workspace = { ...workspace, ...changes };
    },
    setProbe: (next: typeof probe) => {
      probe = next;
    },
  };
}

it("detaches a node_modules junction before Git removal and preserves the outside sentinel, branch and rescue refs", async () => {
  const s = await setup();
  const sentinel = join(s.root, "outside-main-node_modules");
  mkdirSync(sentinel);
  writeFileSync(join(sentinel, "sentinel.txt"), "never delete");
  symlinkSync(
    sentinel,
    join(s.path, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  writeFileSync(join(s.path, "source.txt"), "independent branch");
  git(s.path, "add", "source.txt");
  git(s.path, "commit", "-q", "-m", "unmerged");
  const head = git(s.path, "rev-parse", "HEAD"),
    ref = "refs/bycoda/rewinds/existing/rescue-head";
  git(s.project, "update-ref", ref, head);
  mkdirSync(join(s.path, "temp/verification"), { recursive: true });
  writeFileSync(join(s.path, "temp/verification/result.txt"), "evidence");
  const receipt = await s.apply({ kind: "retentionScheduler" });
  expect(existsSync(s.path)).toBe(false);
  expect(readFileSync(join(sentinel, "sentinel.txt"), "utf8")).toBe("never delete");
  expect(git(s.project, "rev-parse", "refs/heads/by/test")).toBe(head);
  expect(git(s.project, "rev-parse", ref)).toBe(head);
  expect(
    readFileSync(join(receipt.evidenceArchivePath!, "temp/verification/result.txt"), "utf8"),
  ).toBe("evidence");
  expect(receipt.directoryState).toBe("removed");
  expect([...s.operations.values()].map((op) => op.phase)).toEqual(["complete"]);
}, 120_000);

it("refuses a managed removal while the Host holds unsaved editor text, at preview and inside the lease", async () => {
  const s = await setup();
  let unsaved = true;
  const paths: string[] = [];
  s.deps.unsavedEditors = async (path) => {
    paths.push(path);
    return unsaved;
  };
  const service = createWorkspaceRemovalService(s.deps);
  const request = () => ({
    workspaceId: s.workspace.id,
    expectedRevision: s.workspace.revision,
  });
  const blocked = await service.plan(request());
  expect(blocked.blockers).toEqual([
    "Save or close unsaved files under this worktree before removing it.",
  ]);
  expect(paths).toEqual([s.workspace.path]);
  await expect(
    service.apply(
      { ...request(), idempotencyKey: "blocked", planToken: blocked.token },
      { ownerId: "owner", authorizationId: "trusted" },
    ),
  ).rejects.toThrow("Save or close unsaved files");

  // Unsaved text that arrives after a clean preview is caught by the check inside the lease.
  unsaved = false;
  const clean = await service.plan(request());
  expect(clean.blockers).toEqual([]);
  unsaved = true;
  await expect(
    service.apply(
      { ...request(), idempotencyKey: "late", planToken: clean.token },
      { ownerId: "owner", authorizationId: "trusted" },
    ),
  ).rejects.toThrow("Save or close unsaved files");
  expect(existsSync(s.path)).toBe(true);
  expect(s.operations.size).toBe(0);
}, 60_000);

it("cleans a registered workspace below a linked ancestor and detaches only its dependency link", async () => {
  const s = await setup(true);
  const outside = join(s.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "sentinel.txt"), "outside survives");
  symlinkSync(
    outside,
    join(s.path, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const head = git(s.path, "rev-parse", "HEAD");
  const ref = "refs/bycoda/rewinds/linked-ancestor/rescue-head";
  git(s.project, "update-ref", ref, head);
  expect((await s.plan()).blockers).toEqual([]);
  const receipt = await s.apply({ kind: "retentionScheduler" });
  expect(receipt.directoryState).toBe("removed");
  expect(existsSync(s.path)).toBe(false);
  expect(readFileSync(join(outside, "sentinel.txt"), "utf8")).toBe("outside survives");
  expect(git(s.project, "rev-parse", s.workspace.branchRef)).toBe(head);
  expect(git(s.project, "rev-parse", ref)).toBe(head);
}, 120_000);

it.skipIf(process.platform === "win32")(
  "removes only the validated deletion delta of a committed dependency symlink",
  async () => {
    const s = await setup();
    const target = join(s.root, "outside-dependencies");
    mkdirSync(target);
    writeFileSync(join(target, "sentinel"), "preserve");
    git(s.path, "config", "core.symlinks", "true");
    symlinkSync(target, join(s.path, "node_modules"), "dir");
    git(s.path, "add", "-f", "node_modules");
    git(s.path, "commit", "-q", "-m", "committed dependency link");
    expect(git(s.path, "ls-files", "--stage", "node_modules")).toMatch(/^120000 /);
    expect(git(s.path, "status", "--porcelain")).toBe("");
    const head = git(s.path, "rev-parse", "HEAD");
    await s.apply({ kind: "retentionScheduler" });
    expect(existsSync(s.path)).toBe(false);
    expect(readFileSync(join(target, "sentinel"), "utf8")).toBe("preserve");
    expect(git(s.project, "rev-parse", "by/test")).toBe(head);
  },
  120_000,
);

it.skipIf(process.platform === "win32")(
  "recovers a committed dependency symlink interrupted after links-detached and rejects concurrent source edits",
  async () => {
    const setupCommittedLink = async () => {
      const s = await setup();
      const target = join(s.root, "outside-dependencies");
      mkdirSync(target);
      writeFileSync(join(target, "sentinel"), "preserve");
      mkdirSync(join(s.path, "temp"));
      writeFileSync(join(s.path, "temp", "note.txt"), "keep-archive");
      git(s.path, "config", "core.symlinks", "true");
      symlinkSync(target, join(s.path, "node_modules"), "dir");
      git(s.path, "add", "-f", "node_modules");
      git(s.path, "commit", "-q", "-m", "committed dependency link");
      return { s, target };
    };

    // 1. Clean interruption right after links-detached: fresh lease + new service recovers.
    const clean = await setupCommittedLink();
    const head = git(clean.s.project, "rev-parse", "by/test");
    let allowAuthorized = true;
    const originalSave = clean.s.deps.registry.saveOperation.bind(clean.s.deps.registry);
    const interruptedService = createWorkspaceRemovalService({
      ...clean.s.deps,
      registry: {
        ...clean.s.deps.registry,
        saveOperation: async (op, expected) => {
          await originalSave(op, expected);
          if (op.phase === "links-detached") allowAuthorized = false;
        },
      },
      assertAuthorized: async () => {
        if (!allowAuthorized) throw new Error("lease revoked after links-detached");
      },
    });
    const p1 = await interruptedService.plan({
      workspaceId: clean.s.workspace.id,
      expectedRevision: clean.s.workspace.revision,
    });
    await expect(
      interruptedService.apply(
        {
          workspaceId: clean.s.workspace.id,
          expectedRevision: clean.s.workspace.revision,
          planToken: p1.token,
          idempotencyKey: "recover-detached-link",
        },
        { kind: "retentionScheduler" },
      ),
    ).rejects.toThrow("lease revoked after links-detached");
    expect(existsSync(join(clean.s.path, "node_modules"))).toBe(false);
    const blockedOp = [...clean.s.operations.values()][0]!;
    expect(blockedOp.phase).toBe("blocked");
    expect(blockedOp.resumePhase).toBe("links-detached");

    const freshService = createWorkspaceRemovalService(clean.s.deps);
    const recovered = await freshService.recover(blockedOp.id);
    expect(recovered.phase).toBe("complete");
    expect(existsSync(clean.s.path)).toBe(false);
    expect(readFileSync(join(clean.target, "sentinel"), "utf8")).toBe("preserve");
    expect(
      recovered.kind === "removal" &&
        recovered.recoveryIds.some((entry) => existsSync(join(entry, "note.txt"))),
    ).toBe(true);
    expect(git(clean.s.project, "rev-parse", "by/test")).toBe(head);

    // 2. Concurrent source edit after links-detached must still be rejected on recovery.
    const dirty = await setupCommittedLink();
    let allowDirtyAuth = true;
    const originalDirtySave = dirty.s.deps.registry.saveOperation.bind(dirty.s.deps.registry);
    const interruptedDirty = createWorkspaceRemovalService({
      ...dirty.s.deps,
      registry: {
        ...dirty.s.deps.registry,
        saveOperation: async (op, expected) => {
          await originalDirtySave(op, expected);
          if (op.phase === "links-detached") allowDirtyAuth = false;
        },
      },
      assertAuthorized: async () => {
        if (!allowDirtyAuth) throw new Error("lease revoked after links-detached");
      },
    });
    const p2 = await interruptedDirty.plan({
      workspaceId: dirty.s.workspace.id,
      expectedRevision: dirty.s.workspace.revision,
    });
    await expect(
      interruptedDirty.apply(
        {
          workspaceId: dirty.s.workspace.id,
          expectedRevision: dirty.s.workspace.revision,
          planToken: p2.token,
          idempotencyKey: "recover-detached-link-dirty",
        },
        { kind: "retentionScheduler" },
      ),
    ).rejects.toThrow("lease revoked after links-detached");
    writeFileSync(join(dirty.s.path, "source.txt"), "concurrent edit after detach");
    const dirtyOp = [...dirty.s.operations.values()][0]!;
    const freshDirtyService = createWorkspaceRemovalService(dirty.s.deps);
    await expect(freshDirtyService.recover(dirtyOp.id)).rejects.toThrow(/changed|uncommitted/);
    expect(readFileSync(join(dirty.s.path, "source.txt"), "utf8")).toBe(
      "concurrent edit after detach",
    );
    expect(readFileSync(join(dirty.target, "sentinel"), "utf8")).toBe("preserve");
  },
  120_000,
);

async function seedDetachedCommittedLink() {
  const s = await setup();
  const target = join(s.root, "outside-dependencies");
  mkdirSync(target);
  writeFileSync(join(target, "sentinel"), "preserve");
  mkdirSync(join(s.path, "temp"));
  writeFileSync(join(s.path, "temp", "note.txt"), "keep-archive");
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: s.path,
    input: target,
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  git(s.path, "update-index", "--add", "--cacheinfo", `120000,${blob},node_modules`);
  git(s.path, "commit", "-q", "-m", "committed dependency link");
  const head = git(s.path, "rev-parse", "HEAD");
  const files = git(s.path, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter(Boolean);
  const index = resolve(s.path, git(s.path, "rev-parse", "--git-path", "index"));
  const worker = new Worker(new URL("./workspace-cleanup-worker.mjs", import.meta.url), {
    workerData: {
      path: s.path,
      files,
      ignored: [],
      index,
      head,
      branch: s.workspace.branchRef,
      status: "",
      detachedLinks: [["node_modules", target]],
    },
  });
  const fingerprint = await new Promise<string>((resolveFingerprint, reject) => {
    worker.once("message", (result: { fingerprint?: string; error?: string }) => {
      if (result.error || !result.fingerprint)
        reject(new Error(result.error ?? "fingerprint failed"));
      else resolveFingerprint(result.fingerprint);
    });
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`worker exited (${code})`)));
  }).finally(() => worker.terminate());
  const op: WorkspaceRemovalJournal = {
    id: "detached-link-op",
    workspaceId: s.workspace.id,
    idempotencyKey: "detached-link-op",
    expectedRevision: s.workspace.revision,
    kind: "removal",
    phase: "blocked",
    resumePhase: "links-detached",
    createdAt: 1,
    updatedAt: 1,
    automatic: true,
    detachedTrackedLinks: { node_modules: target },
    recoveryIds: [],
    plan: {
      token: "detached-plan",
      expiresAt: Date.now() + 60_000,
      workspaceId: s.workspace.id,
      expectedRevision: s.workspace.revision,
      path: s.path,
      branchRef: s.workspace.branchRef,
      head,
      statusFingerprint: fingerprint,
      dirty: false,
      preservationRequired: false,
      blockers: [],
      links: [{ path: join(s.path, "node_modules"), kind: "dependencySymlink" }],
    },
  };
  s.operations.set(op.id, op);
  return { s, target, head, op };
}

it("recovers a journaled detached tracked symlink across restart", async () => {
  const clean = await seedDetachedCommittedLink();
  const recovered = await createWorkspaceRemovalService(clean.s.deps).recover(clean.op.id);
  expect(recovered.phase).toBe("complete");
  expect(existsSync(clean.s.path)).toBe(false);
  expect(readFileSync(join(clean.target, "sentinel"), "utf8")).toBe("preserve");
  expect(
    recovered.kind === "removal" &&
      recovered.recoveryIds.some((entry) => existsSync(join(entry, "note.txt"))),
  ).toBe(true);
  expect(git(clean.s.project, "rev-parse", "by/test")).toBe(clean.head);
}, 120_000);

it("rejects concurrent source edits or replaced entries when recovering a detached tracked symlink", async () => {
  const dirty = await seedDetachedCommittedLink();
  writeFileSync(join(dirty.s.path, "source.txt"), "concurrent edit after detach");
  await expect(createWorkspaceRemovalService(dirty.s.deps).recover(dirty.op.id)).rejects.toThrow(
    /changed|uncommitted/,
  );
  expect(readFileSync(join(dirty.s.path, "source.txt"), "utf8")).toBe(
    "concurrent edit after detach",
  );
  expect(readFileSync(join(dirty.target, "sentinel"), "utf8")).toBe("preserve");

  const replaced = await seedDetachedCommittedLink();
  writeFileSync(join(replaced.s.path, "node_modules"), "new regular file");
  await expect(
    createWorkspaceRemovalService(replaced.s.deps).recover(replaced.op.id),
  ).rejects.toThrow(/changed|uncommitted/);
  expect(readFileSync(join(replaced.s.path, "node_modules"), "utf8")).toBe("new regular file");
}, 120_000);

it.skipIf(process.platform === "win32")(
  "rejects unrelated edits made while detaching a committed dependency link",
  async () => {
    const s = await setup();
    const target = join(s.root, "outside-dependencies");
    mkdirSync(target);
    git(s.path, "config", "core.symlinks", "true");
    symlinkSync(target, join(s.path, "node_modules"), "dir");
    git(s.path, "add", "-f", "node_modules");
    git(s.path, "commit", "-q", "-m", "committed dependency link");
    await expect(
      guardedRemoveWorkspace({
        projectCwd: s.project,
        managedRoot: s.managedRoot,
        path: s.path,
        branchRef: s.workspace.branchRef,
        archiveRoot: s.archiveRoot,
        operationId: "detachment-drift",
        inUse: () => false,
        phase: async (phase) => {
          if (phase === "links-detached")
            writeFileSync(join(s.path, "source.txt"), "concurrent edit");
        },
      }),
    ).rejects.toThrow(/changed|uncommitted/);
    expect(readFileSync(join(s.path, "source.txt"), "utf8")).toBe("concurrent edit");
    expect(git(s.project, "worktree", "list", "--porcelain")).toContain(
      realpathSync(s.path).replaceAll("\\", "/"),
    );
  },
  120_000,
);

it.skipIf(process.platform === "win32")(
  "rejects concurrent source drift before the link-detachment baseline is captured",
  async () => {
    const s = await setup();
    const target = join(s.root, "outside-dependencies");
    mkdirSync(target);
    symlinkSync(target, join(s.path, "node_modules"), "dir");
    git(s.path, "add", "-f", "node_modules");
    git(s.path, "commit", "-q", "-m", "committed dependency link");
    const original = processExecution.runGitText;
    let statuses = 0;
    vi.spyOn(processExecution, "runGitText").mockImplementation(async (args, options) => {
      if (args.includes("status") && ++statuses === 2)
        writeFileSync(join(s.path, "source.txt"), "concurrent edit before detachment baseline");
      return original(args, options);
    });
    await expect(
      guardedRemoveWorkspace({
        projectCwd: s.project,
        managedRoot: s.managedRoot,
        path: s.path,
        branchRef: s.workspace.branchRef,
        archiveRoot: s.archiveRoot,
        operationId: "pre-detachment-baseline-drift",
        inUse: () => false,
      }),
    ).rejects.toThrow(/changed|uncommitted/);
    expect(statuses).toBeGreaterThanOrEqual(2);
    expect(readFileSync(join(s.path, "source.txt"), "utf8")).toBe(
      "concurrent edit before detachment baseline",
    );
    expect(git(s.project, "worktree", "list", "--porcelain")).toContain(
      realpathSync(s.path).replaceAll("\\", "/"),
    );
  },
  120_000,
);

it("blocks automatic dirty cleanup; authenticated owner confirmation privately preserves staged, unstaged and untracked source", async () => {
  const s = await setup();
  writeFileSync(join(s.path, "source.txt"), "staged");
  git(s.path, "add", "source.txt");
  writeFileSync(join(s.path, "source.txt"), "unstaged");
  writeFileSync(join(s.path, "draft.txt"), "draft");
  await expect(s.apply({ kind: "retentionScheduler" })).rejects.toThrow(
    "Cleanup blocked: uncommitted changes",
  );
  expect(s.operations.size).toBe(0);
  const receipt = await s.apply();
  expect(readFileSync(join(receipt.evidenceArchivePath!, "source/source.txt"), "utf8")).toBe(
    "unstaged",
  );
  expect(readFileSync(join(receipt.evidenceArchivePath!, "source/draft.txt"), "utf8")).toBe(
    "draft",
  );
  expect(existsSync(join(receipt.evidenceArchivePath!, "index"))).toBe(true);
  const rescue = receipt.recoveryIds.find((id) => id.startsWith("refs/"))!;
  expect(git(s.project, "rev-parse", rescue)).toBe(s.workspace.baseCommit);
  git(s.project, "gc", "--prune=now");
  const indexRef = receipt.recoveryIds.find((id) => id.endsWith("/rescue-index"))!;
  expect(git(s.project, "show", `${indexRef}:source.txt`)).toBe("staged");
}, 120_000);

it("binds owner approval to file contents, not only porcelain status, and never trusts caller-mutated plan data", async () => {
  const s = await setup();
  writeFileSync(join(s.path, "source.txt"), "first");
  const p = await s.plan();
  p.statusFingerprint = "forged";
  p.dirty = false;
  writeFileSync(join(s.path, "source.txt"), "second");
  await expect(
    s.service.apply(
      {
        workspaceId: s.workspace.id,
        expectedRevision: 1,
        idempotencyKey: "cleanup",
        planToken: p.token,
      },
      { ownerId: "owner", authorizationId: "trusted" },
    ),
  ).rejects.toThrow("fingerprint changed");
  expect(readFileSync(join(s.path, "source.txt"), "utf8")).toBe("second");
  const renewed = await s.plan();
  const receipt = await s.service.apply(
    {
      workspaceId: s.workspace.id,
      expectedRevision: s.workspace.revision,
      idempotencyKey: "renewed-owner-preview",
      planToken: renewed.token,
    },
    { ownerId: "owner", authorizationId: "trusted" },
  );
  expect(receipt.directoryState).toBe("removed");
  expect(readFileSync(join(receipt.evidenceArchivePath!, "source/source.txt"), "utf8")).toBe(
    "second",
  );
}, 120_000);

it("a status failure is unknown and leaves the directory untouched", async () => {
  const s = await setup();
  const index = git(s.path, "rev-parse", "--path-format=absolute", "--git-path", "index");
  writeFileSync(index, "invalid index");
  const p = await s.plan();
  expect(p.blockers.length).toBeGreaterThan(0);
  await expect(
    s.service.apply(
      {
        workspaceId: s.workspace.id,
        expectedRevision: 1,
        idempotencyKey: "cleanup",
        planToken: p.token,
      },
      { kind: "retentionScheduler" },
    ),
  ).rejects.toThrow();
  expect(existsSync(s.path)).toBe(true);
}, 120_000);

it("blocks unknown/unapproved links without entering or detaching them", async () => {
  const s = await setup();
  const outside = join(s.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "sentinel"), "safe");
  symlinkSync(
    outside,
    join(s.path, "user-data"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const p = await s.plan();
  expect(p.blockers.join(" ")).toContain("Unsafe");
  await expect(s.apply()).rejects.toThrow("Unsafe");
  expect(lstatSync(join(s.path, "user-data")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(outside, "sentinel"), "utf8")).toBe("safe");
}, 120_000);

it("rejects main, external paths, repository mismatch and expired/unauthorized plans", async () => {
  const s = await setup();
  s.setWorkspace({ path: s.project });
  expect((await s.plan()).blockers.join(" ")).toContain("outside");
  s.setWorkspace({ path: s.path, repositoryId: join(s.root, "unknown.git") });
  expect((await s.plan()).blockers.join(" ")).toContain("identity");
  s.setWorkspace({ repositoryId: join(s.project, ".git") });
  await expect(s.apply({ ownerId: "intruder", authorizationId: "trusted" })).rejects.toThrow(
    "authorized",
  );
  let time = 0;
  const service = createWorkspaceRemovalService({ ...s.deps, now: () => time });
  const p = await service.plan({ workspaceId: s.workspace.id, expectedRevision: 1 });
  time = 999999;
  await expect(
    service.apply(
      {
        workspaceId: s.workspace.id,
        expectedRevision: 1,
        idempotencyKey: "expired",
        planToken: p.token,
      },
      { kind: "retentionScheduler" },
    ),
  ).rejects.toThrow("expired");
}, 120_000);

it("atomically fences starts while reserving and rejects active, unknown or unfinished-recovery activity", async () => {
  const s = await setup();
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  s.setProbe(async () => {
    await waiting;
    return [];
  });
  const reserving = s.reservations.reserve({
    workspaceId: s.workspace.id,
    operationId: "op",
    purpose: "removal",
    expectedRevision: 1,
  });
  await expect(
    s.reservations.start({ workspaceId: s.workspace.id, kind: "shell", ownerId: "owner" }),
  ).rejects.toThrow("reserved");
  finish();
  const reservation = await reserving;
  await s.reservations.release(reservation.id);
  const activity = await s.reservations.start({
    workspaceId: s.workspace.id,
    kind: "provider",
    ownerId: "owner",
  });
  await expect(
    s.reservations.reserve({
      workspaceId: s.workspace.id,
      operationId: "op",
      purpose: "removal",
      expectedRevision: 1,
    }),
  ).rejects.toThrow("in use");
  await s.reservations.stop(activity.id);
  s.setProbe(async () => {
    throw new Error("activity unavailable");
  });
  await expect(s.apply()).rejects.toThrow("unavailable");
  expect(existsSync(s.path)).toBe(true);
}, 120_000);

it("settles a missing workspace directory while preserving both stale registrations", async () => {
  const s = await setup();
  const sibling = join(s.root, "missing-sibling");
  git(s.project, "worktree", "add", "--detach", sibling, "HEAD");
  rmSync(sibling, { recursive: true, force: true });
  rmSync(s.path, { recursive: true, force: true });
  const receipt = await s.apply();
  expect(receipt.directoryState).toBe("removed");
  const listed = git(s.project, "worktree", "list", "--porcelain").split(/\r?\n/);
  expect(listed).toContain(`worktree ${s.path.replaceAll("\\", "/")}`);
  expect(listed).toContain(`worktree ${sibling.replaceAll("\\", "/")}`);
  expect(git(s.project, "branch", "--list", "by/test")).toContain("by/test");
}, 120_000);
it("returns an idempotent receipt and rejects payload reuse", async () => {
  const s = await setup();
  const p = await s.plan();
  const request = {
    workspaceId: s.workspace.id,
    expectedRevision: 1,
    idempotencyKey: "cleanup",
    planToken: p.token,
  };
  const receipt = await s.service.apply(request, { kind: "retentionScheduler" });
  expect(await s.service.apply(request, { kind: "retentionScheduler" })).toEqual(receipt);
  await expect(
    s.service.apply({ ...request, planToken: "different" }, { kind: "retentionScheduler" }),
  ).rejects.toThrow("payload changed");
}, 120_000);

it("reconciles journaled partially deleted Windows-style remnants after restart while preserving residual files", async () => {
  const s = await setup();
  const p = await s.plan();
  git(s.project, "worktree", "remove", s.path);
  mkdirSync(s.path);
  writeFileSync(join(s.path, "locked-output.txt"), "retained");
  const op: WorkspaceRemovalOperation = {
    id: "partial",
    workspaceId: s.workspace.id,
    idempotencyKey: "partial",
    expectedRevision: 1,
    kind: "removal",
    phase: "blocked",
    resumePhase: "evidence-preserved",
    createdAt: 1,
    updatedAt: 1,
    plan: p,
    recoveryIds: [],
  };
  s.operations.set(op.id, op);
  const unavailable = createWorkspaceRemovalService({ ...s.deps, withRemovalLease: undefined });
  await expect(unavailable.recover(op.id)).rejects.toThrow("fresh desktop removal lease");
  expect(existsSync(join(s.path, "locked-output.txt"))).toBe(true);
  expect(s.operations.get(op.id)?.phase).toBe("blocked");
  const fresh = createWorkspaceRemovalService(s.deps);
  s.setProbe(async () => [
    {
      id: "terminal",
      workspaceId: s.workspace.id,
      kind: "shell",
      ownerId: "new-terminal",
      startedAt: 2,
    },
  ]);
  await expect(fresh.recover(op.id)).rejects.toThrow("Workspace is still in use");
  expect(existsSync(join(s.path, "locked-output.txt"))).toBe(true);
  expect(s.operations.get(op.id)?.phase).toBe("blocked");
  s.setProbe(async () => []);
  const result = await fresh.recover(op.id);
  expect(result.phase).toBe("complete");
  expect(existsSync(s.path)).toBe(false);
  expect(
    result.kind === "removal" &&
      result.recoveryIds.some((path) => existsSync(join(path, "locked-output.txt"))),
  ).toBe(true);
}, 120_000);

it("recovers a journal after Git unregisters before the host writes its next phase", async () => {
  const s = await setup();
  const p = await s.plan();
  const op: WorkspaceRemovalOperation = {
    id: "interrupted",
    workspaceId: s.workspace.id,
    idempotencyKey: "interrupted",
    expectedRevision: 1,
    kind: "removal",
    phase: "evidence-preserved",
    createdAt: 1,
    updatedAt: 1,
    plan: p,
    recoveryIds: [],
  };
  s.operations.set(op.id, op);
  git(s.project, "worktree", "remove", s.path);
  expect((await s.service.recover(op.id)).phase).toBe("complete");
}, 120_000);

it("validates a managed root symlink without following its outside target", async () => {
  const s = await setup();
  const alias = join(s.root, "alias");
  symlinkSync(s.managedRoot, alias, process.platform === "win32" ? "junction" : "dir");
  await expect(
    guardedRemoveWorkspace({
      projectCwd: s.project,
      managedRoot: alias,
      path: join(alias, "wt-test"),
      branchRef: s.workspace.branchRef,
      archiveRoot: s.archiveRoot,
      operationId: "unsafe",
      inUse: () => false,
    }),
  ).rejects.toThrow("reparse");
  expect(existsSync(s.path)).toBe(true);
  expect(await inventoryWorkspaceLinks(s.path)).toEqual([]);
}, 120_000);

it("automatic recovery rechecks current pins and retention policy after restart", async () => {
  const s = await setup();
  const p = await s.plan();
  const op: WorkspaceRemovalOperation = {
    id: "automatic",
    workspaceId: s.workspace.id,
    idempotencyKey: "automatic",
    expectedRevision: 1,
    kind: "removal",
    phase: "blocked",
    resumePhase: "reserved",
    createdAt: 1,
    updatedAt: 1,
    plan: p,
    recoveryIds: [],
  };
  s.operations.set(op.id, { ...op, automatic: true } as WorkspaceRemovalOperation);
  s.setWorkspace({ pinned: true });
  await expect(createWorkspaceRemovalService(s.deps).recover(op.id)).rejects.toThrow("eligible");
  expect(existsSync(s.path)).toBe(true);
}, 120_000);

it("recovery never force-removes newly dirty intact source after its earlier preservation", async () => {
  const s = await setup();
  const p = await s.plan();
  const op: WorkspaceRemovalOperation = {
    id: "changed",
    workspaceId: s.workspace.id,
    idempotencyKey: "changed",
    expectedRevision: 1,
    kind: "removal",
    phase: "evidence-preserved",
    createdAt: 1,
    updatedAt: 1,
    plan: p,
    recoveryIds: [],
  };
  s.operations.set(op.id, op);
  writeFileSync(join(s.path, "later-owner-draft.txt"), "new work");
  await expect(s.service.recover(op.id)).rejects.toThrow("owner preview");
  expect(readFileSync(join(s.path, "later-owner-draft.txt"), "utf8")).toBe("new work");
}, 120_000);

it("rechecks authorization after beforeDetach so a lease revoked during journaling does not detach links", async () => {
  const s = await setup();
  const target = join(s.root, "outside-dependencies");
  mkdirSync(target);
  writeFileSync(join(target, "sentinel"), "preserve");
  writeFileSync(join(s.path, ".gitignore"), "/node_modules\n");
  git(s.path, "add", ".gitignore");
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: s.path,
    input: target,
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  git(s.path, "update-index", "--add", "--cacheinfo", `120000,${blob},tracked_link`);
  git(s.path, "commit", "-q", "-m", "tracked link and ignored node_modules");
  symlinkSync(
    target,
    join(s.path, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );

  let authorized = true;
  let beforeDetachCalls = 0;
  let linksDetachedPhase = false;
  await expect(
    guardedRemoveWorkspace({
      projectCwd: s.project,
      managedRoot: s.managedRoot,
      path: s.path,
      branchRef: s.workspace.branchRef,
      archiveRoot: s.archiveRoot,
      operationId: "revoke-during-before-detach",
      detachedTrackedLinks: { tracked_link: target },
      assertAuthorized: async () => {
        if (!authorized) throw new Error("lease revoked during beforeDetach");
      },
      beforeDetach: async () => {
        beforeDetachCalls += 1;
        await Promise.resolve();
        authorized = false;
      },
      inUse: () => false,
      phase: async (phase) => {
        if (phase === "links-detached") linksDetachedPhase = true;
      },
    }),
  ).rejects.toThrow("lease revoked during beforeDetach");

  expect(beforeDetachCalls).toBe(1);
  expect(linksDetachedPhase).toBe(false);
  expect(lstatSync(join(s.path, "node_modules")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(target, "sentinel"), "utf8")).toBe("preserve");
}, 120_000);

it("keeps the journal consistent for recovery when authorization fails right after beforeDetach saves", async () => {
  const s = await setup();
  const target = join(s.root, "outside-dependencies");
  mkdirSync(target);
  writeFileSync(join(target, "sentinel"), "preserve");
  let canSymlink = true;
  try {
    symlinkSync(target, join(s.path, "node_modules"), "dir");
  } catch {
    canSymlink = false;
  }
  if (!canSymlink) return;

  mkdirSync(join(s.path, "temp"));
  writeFileSync(join(s.path, "temp", "note.txt"), "keep-archive");
  git(s.path, "config", "core.symlinks", "true");
  git(s.path, "add", "-f", "node_modules");
  git(s.path, "commit", "-q", "-m", "committed dependency link");

  const dbPath = join(s.root, "before-detach-auth.db");
  const store = new HostStore(dbPath);
  await store.ready;
  await store.insertManagedWorkspace(s.workspace);
  let authorized = true;
  const update = s.deps.registry.update.bind(s.deps.registry);
  const save = s.deps.registry.saveOperation.bind(s.deps.registry);
  const service = createWorkspaceRemovalService({
    ...s.deps,
    registry: {
      ...s.deps.registry,
      update: async (request) => {
        await store.db.checkAuthorization();
        const result = await update(request);
        await store.updateManagedWorkspace(result, request.expectedRevision);
        return result;
      },
      saveOperation: async (op, phase) => {
        await store.saveWorkspaceOperation(op, phase);
        await save(op, phase);
        if (
          op.kind === "removal" &&
          "detachedTrackedLinks" in op &&
          op.detachedTrackedLinks &&
          op.phase === "reserved"
        )
          authorized = false;
      },
    },
    assertAuthorized: async () => {
      if (!authorized) throw new Error("lease revoked right after beforeDetach");
    },
    recoveryBookkeeping: (work) => store.db.runRecoveryBookkeeping(work),
  });
  try {
    const plan = await service.plan({
      workspaceId: s.workspace.id,
      expectedRevision: s.workspace.revision,
    });
    await expect(
      store.db.withAuthorization(
        async () => authorized,
        () =>
          service.apply(
            {
              workspaceId: s.workspace.id,
              expectedRevision: s.workspace.revision,
              planToken: plan.token,
              idempotencyKey: "revoke-after-before-detach-save",
            },
            { kind: "retentionScheduler" },
          ),
      ),
    ).rejects.toThrow("lease revoked right after beforeDetach");

    expect(lstatSync(join(s.path, "node_modules")).isSymbolicLink()).toBe(true);
    const savedOp = (await store.workspaceOperations(s.workspace.id))[0]!;
    expect(savedOp.kind === "removal" && savedOp.phase).toBe("blocked");
    expect(savedOp.kind === "removal" && savedOp.resumePhase).toBe("reserved");

    authorized = true;
    const recovered = await createWorkspaceRemovalService({
      ...s.deps,
      registry: {
        ...s.deps.registry,
        update: async (request) => {
          const result = await update(request);
          await store.updateManagedWorkspace(result, request.expectedRevision);
          return result;
        },
        saveOperation: async (op, phase) => {
          await store.saveWorkspaceOperation(op, phase);
          await save(op, phase);
        },
      },
      recoveryBookkeeping: (work) => store.db.runRecoveryBookkeeping(work),
    }).recover(savedOp.id);
    expect(recovered.phase).toBe("complete");
    expect(existsSync(s.path)).toBe(false);
    expect(readFileSync(join(target, "sentinel"), "utf8")).toBe("preserve");
  } finally {
    await store.close();
  }
}, 120_000);
