import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { createManagedWorkspaceRuntime } from "./managed-workspace-runtime";
import { createManagedNativeRewind } from "./managed-native-rewind";
import * as workspaceRetention from "../workspaces/workspace-retention";
import { DEFAULT_WORKSPACE_POLICY } from "../workspaces/workspace-contracts";
import { withHostGitMutation } from "../git/git-mutations";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture(
  options: Parameters<typeof createManagedWorkspaceRuntime>[2] = {},
  gitRepository = true,
) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "managed-runtime-")));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
  writeFileSync(join(root, "source.txt"), "base\n");
  if (gitRepository) {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("add", "source.txt");
    git("commit", "-qm", "base");
  }
  mkdirSync(join(root, "private"));
  const store = new HostStore(join(root, "private", "host.db"));
  const send = vi.fn(async () => {});
  const engine = new HostEngine(store, {
    codex: {
      send,
      bind: () => {},
      stop: async () => {},
      cancel: async () => {},
      approve: () => {},
      answer: () => {},
    },
  });
  const project = await engine.openProject(root);
  const runtime = createManagedWorkspaceRuntime(store, engine, options);
  // These fixtures exercise the retained experimental path unless a test disables it.
  await runtime.exactGitRewind.save(true);
  cleanups.push(async () => {
    runtime.retention.stop();
    await engine.close();
    await store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await runtime.withOwner("test-owner", (owner) =>
    runtime.policy.update(
      {
        projectId: project.id,
        environmentId: store.environmentId,
        expectedRevision: 0,
        idempotencyKey: "policy",
        policy: {
          root: join(root, "worktrees"),
          disk: { minimumFreeBytes: 1, budgetBytes: 1024 ** 3, warningRatio: 0.8 },
        },
      },
      owner,
    ),
  );
  const request = {
    projectId: project.id,
    environmentId: store.environmentId,
    owner: { kind: "session" as const, id: "owned-session" },
    slug: "source",
    idempotencyKey: "prepare",
    choice: { defaultMode: "worktree" as const },
  };
  return { root, git, store, engine, runtime, project, request, send };
}

it.each([
  { materializedBytes: 2e12, freeBytes: 1e12, reason: "workspace directory quota exceeded" },
  { materializedBytes: 1, freeBytes: 0, reason: "minimum free disk space not met" },
  {
    materializedBytes: null,
    freeBytes: 1e12,
    reason: "workspace directory size could not be measured",
  },
  { materializedBytes: 1, freeBytes: null, reason: "free disk space could not be measured" },
  {
    materializedBytes: 1,
    freeBytes: 1e12,
    invalidPolicy: true,
    reason: "workspace storage policy could not be verified",
  },
])(
  "explains storage rejection: $reason",
  async ({ materializedBytes, freeBytes, reason, invalidPolicy }) => {
    const f = await fixture();
    await f.runtime.recover();
    vi.spyOn(workspaceRetention, "measureWorkspaceStorage").mockResolvedValueOnce(
      workspaceRetention.evaluateWorkspaceStorage(
        join(f.root, "worktrees"),
        { materializedBytes, freeBytes, sharedCacheBytes: null, recoveryBytes: null },
        invalidPolicy ? { ...DEFAULT_WORKSPACE_POLICY.disk, warningRatio: 0 } : undefined,
      ),
    );
    await expect(f.runtime.registry.prepare(f.request)).rejects.toThrow(reason);
  },
);

it("names each startup recovery step so a stalled boot shows which one holds it", async () => {
  // Boot once blocked 93 s inside recovery-managed without saying which step ran.
  const f = await fixture();
  const steps: string[] = [];
  const step = <T>(name: string, work: () => Promise<T>) => {
    steps.push(name);
    return work();
  };
  await f.runtime.recover(undefined, step);
  expect(steps).toEqual([
    "startup-turns",
    "activities",
    "rewind",
    "fetch-refs",
    "branch-renames",
    "operations",
    "sibling-journal",
    "orphan-reservations",
    "retired-native-buffer-files",
    "startup-turns-final",
  ]);
});

it("prepares another worktree when an existing workspace contains a source junction", async () => {
  const f = await fixture();
  await f.runtime.recover();
  const first = (await f.runtime.registry.prepare(f.request)).workspace;
  const outside = join(f.root, "external-assets");
  mkdirSync(outside);
  writeFileSync(join(outside, "sentinel"), "outside source must remain untouched");
  symlinkSync(
    outside,
    join(first.path, "assets"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const status = await f.runtime.storageStatus({
    projectId: f.project.id,
    environmentId: f.store.environmentId,
  });
  expect(status.materialization).toBe("allowed");
  const next = await f.runtime.registry.prepare({
    ...f.request,
    owner: { kind: "session", id: "another-session" },
    slug: "another",
    idempotencyKey: "prepare-another",
  });
  expect(next.workspace.path).not.toBe(first.path);
  expect(existsSync(join(next.workspace.path, "source.txt"))).toBe(true);
  expect(existsSync(join(outside, "sentinel"))).toBe(true);
});

it("reads legacy registry paths beneath an aliased ancestor and rejects a linked workspace entry", async () => {
  const f = await fixture();
  await f.runtime.recover();
  const { workspace } = await f.runtime.registry.prepare(f.request);
  const alias = join(f.root, "alias");
  symlinkSync(f.root, alias, process.platform === "win32" ? "junction" : "dir");
  const legacy = {
    ...workspace,
    path: join(alias, "worktrees", basename(workspace.path)),
  };
  // Seed a pre-canonicalization row directly; the public write API must keep
  // rejecting path changes to an existing workspace's immutable identity.
  await f.store.db
    .prepare("UPDATE managed_workspaces SET path=?, payload=? WHERE id=?")
    .run(legacy.path, JSON.stringify(legacy), workspace.id);
  expect((await f.runtime.workspace(workspace.id)).path).toBe(workspace.path);
  const created = await f.engine.command({
    type: "create",
    commandId: "legacy-aliased-create",
    projectId: f.project.id,
    workspaceId: workspace.id,
    worktreeCwd: legacy.path,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const current = await f.store.session(created.sessionId);
  await f.store.save(
    {
      ...current,
      revision: current.revision + 1,
      session: { ...current.session, cwd: legacy.path, worktreeCwd: legacy.path },
    },
    { type: "test.legacy-aliased-session" },
  );
  await f.engine.command({
    type: "send",
    commandId: "legacy-aliased-send",
    sessionId: created.sessionId,
    text: "Keep using this owned workspace",
  });
  await f.engine.waitForRun(created.sessionId, (await f.store.session(created.sessionId)).runId);
  expect(f.send).toHaveBeenCalledWith(expect.objectContaining({ cwd: workspace.path }));
  const saved = await f.store.session(created.sessionId);
  const unidentified = { ...saved.session, cwd: legacy.path, worktreeCwd: legacy.path };
  delete unidentified.workspaceId;
  delete unidentified.workspaceRevision;
  await f.store.save(
    { ...saved, revision: saved.revision + 1, session: unidentified },
    { type: "test.legacy-session-without-workspace-identity" },
  );
  await expect(
    f.engine.command({
      type: "send",
      commandId: "legacy-aliased-unidentified-send",
      sessionId: created.sessionId,
      text: "Requires owned workspace identity",
    }),
  ).rejects.toThrow("authoritative workspace identity");
  const endpoint = join(f.root, "linked-workspace");
  symlinkSync(workspace.path, endpoint, process.platform === "win32" ? "junction" : "dir");
  await f.store.db
    .prepare("UPDATE managed_workspaces SET path=?, payload=? WHERE id=?")
    .run(endpoint, JSON.stringify({ ...legacy, path: endpoint }), workspace.id);
  await expect(f.runtime.workspace(workspace.id)).rejects.toThrow("symbolic link or reparse point");
});

it.each(["explicit", "policy"])(
  "prepares an owned workspace at the Host creation boundary for %s worktree mode",
  async (mode) => {
    const f = await fixture();
    await f.runtime.recover();
    if (mode === "policy")
      await f.runtime.withOwner("test-owner", (owner) =>
        f.runtime.policy.update(
          {
            projectId: f.project.id,
            environmentId: f.store.environmentId,
            expectedRevision: 1,
            idempotencyKey: "worktree-policy",
            policy: {
              defaultMode: "worktree",
              root: join(f.root, "worktrees"),
              disk: { minimumFreeBytes: 1 },
            },
          },
          owner,
        ),
      );
    const command = {
      type: "create",
      commandId: "older-client",
      projectId: f.project.id,
      harness: "codex",
      model: "fixture",
      runtimeMode: "supervised",
      ...(mode === "explicit" ? { workspaceMode: "worktree" } : {}),
    };
    const created = await f.engine.command(command);
    expect(await f.engine.command(command)).toEqual(created);
    const session = (await f.store.session(created.sessionId)).session;
    expect(session.workspaceId).toBeTruthy();
    expect(session.cwd).not.toBe(f.root);
    expect(session.worktreeCwd).toBe(session.cwd);
    expect((await f.runtime.workspace(session.workspaceId!)).owner).toEqual({
      kind: "session",
      id: created.sessionId,
    });
    await f.engine.command({
      type: "send",
      commandId: "older-send",
      sessionId: created.sessionId,
      text: "Work independently",
    });
    await f.engine.waitForRun(created.sessionId, (await f.store.session(created.sessionId)).runId);
    expect(f.send).toHaveBeenCalledWith(expect.objectContaining({ cwd: session.cwd }));
    const prepare = vi
      .spyOn(f.runtime.registry, "prepare")
      .mockRejectedValueOnce(new Error("Preparation unavailable"));
    await expect(f.engine.command({ ...command, commandId: "preparation-failed" })).rejects.toThrow(
      "Preparation unavailable",
    );
    expect(prepare).toHaveBeenCalledOnce();
    expect((await f.store.sessions()).filter((entry) => entry.session.cwd === f.root)).toHaveLength(
      0,
    );
  },
);

it("creates a client without a workspace choice in the current checkout without managed admission", async () => {
  const f = await fixture();
  // Current execution does not need managed startup recovery or registry writes.
  const prepare = vi
    .spyOn(f.runtime.registry, "prepare")
    .mockRejectedValue(new Error("Preparation unavailable"));
  const command = {
    type: "create",
    commandId: "default-current",
    projectId: f.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  };
  const created = await f.engine.command(command);
  expect(await f.engine.command(command)).toEqual(created);
  const session = (await f.store.session(created.sessionId)).session;
  expect(session.cwd).toBe(f.root);
  expect(session.workspaceMode).toBe("current");
  expect(session.workspaceId).toBeUndefined();
  expect(session.worktreeCwd).toBeUndefined();
  expect(prepare).not.toHaveBeenCalled();
  expect(await f.runtime.list()).toEqual([]);
});

it("does not turn an unknown policy into current-checkout execution", async () => {
  const f = await fixture();
  vi.spyOn(f.runtime.policy, "resolve").mockRejectedValueOnce(new Error("Policy unavailable"));
  await expect(
    f.engine.command({
      type: "create",
      commandId: "unknown-policy",
      projectId: f.project.id,
      harness: "codex",
      model: "fixture",
      runtimeMode: "supervised",
    }),
  ).rejects.toThrow("Policy unavailable");
  expect(await f.store.sessions()).toEqual([]);
});

it.each([
  ["handoff", true],
  ["secondOpinion", true],
  ["handoff", false],
  ["secondOpinion", false],
] as const)(
  "starts %s in Current without managed admission (Git repository: %s)",
  async (mode, gitRepository) => {
    const f = await fixture({}, gitRepository);
    const prepare = vi
      .spyOn(f.runtime.registry, "prepare")
      .mockRejectedValue(new Error("Must not prepare"));
    const created = await f.engine.command({
      type: "create",
      commandId: "explicit-current",
      projectId: f.project.id,
      workspaceMode: "current",
      harness: "codex",
      model: "fixture",
      runtimeMode: "supervised",
    });
    const source = await f.store.session(created.sessionId);
    expect(source.session.cwd).toBe(f.root);
    await f.store.save(
      {
        ...source,
        revision: source.revision + 1,
        session: {
          ...source.session,
          harness: "claude",
          blocks: [
            { id: "legacy-user", role: "user", text: "Existing current-mode work" },
            { id: "legacy-reply", role: "assistant", text: "Context to transfer" },
          ],
        },
      },
      { type: "test.legacy-current" },
    );
    const input = {
      sessionId: created.sessionId,
      sourceBlockId: "legacy-reply",
      expectedRevision: source.revision + 1,
      mode,
      harness: "codex",
      model: "fixture",
      modelSettings: {},
    };
    const preview = await f.engine.previewContextual(input);
    const command = {
      ...input,
      type: "contextual",
      commandId: "legacy-handoff",
      previewDigest: preview.digest,
    };
    const destination = await f.engine.command(command);
    expect(await f.engine.command(command)).toEqual(destination);
    await f.engine.waitForRun(
      destination.sessionId,
      (await f.store.session(destination.sessionId)).runId,
    );
    const session = (await f.store.session(destination.sessionId)).session;
    expect(session.workspaceId).toBeUndefined();
    expect(session.workspaceMode).toBe("current");
    expect(session.cwd).toBe(f.root);
    expect(prepare).not.toHaveBeenCalled();
    expect(await f.runtime.list()).toEqual([]);
    if (mode === "secondOpinion")
      expect(f.send).toHaveBeenCalledWith(expect.objectContaining({ cwd: f.root }));
    expect((await f.store.session(created.sessionId)).session.cwd).toBe(f.root);
    vi.spyOn(f.runtime.policy, "resolve").mockRejectedValueOnce(
      new Error("Contextual policy unavailable"),
    );
    await expect(
      f.engine.command({ ...command, commandId: "unknown-contextual-policy" }),
    ).rejects.toThrow("Contextual policy unavailable");
    expect(await f.store.sessions()).toHaveLength(2);
  },
);

it("starts a managed source's Current contextual session in the project checkout", async () => {
  const f = await fixture();
  await f.runtime.recover();
  const created = await f.engine.command({
    type: "create",
    commandId: "managed-source",
    projectId: f.project.id,
    workspaceMode: "worktree",
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const source = await f.store.session(created.sessionId);
  await f.store.save(
    {
      ...source,
      revision: source.revision + 1,
      session: {
        ...source.session,
        harness: "claude",
        blocks: [
          { id: "managed-user", role: "user", text: "Owned workspace work" },
          { id: "managed-reply", role: "assistant", text: "Completed work" },
        ],
      },
    },
    { type: "test.managed-contextual-source" },
  );
  const input = {
    sessionId: created.sessionId,
    sourceBlockId: "managed-reply",
    expectedRevision: source.revision + 1,
    mode: "secondOpinion",
    harness: "codex",
    model: "fixture",
    modelSettings: {},
  };
  const preview = await f.engine.previewContextual(input);
  const destination = await f.engine.command({
    ...input,
    type: "contextual",
    commandId: "managed-source-current-context",
    previewDigest: preview.digest,
  });
  await f.engine.waitForRun(
    destination.sessionId,
    (await f.store.session(destination.sessionId)).runId,
  );
  const session = (await f.store.session(destination.sessionId)).session;
  expect(session).toMatchObject({ cwd: f.root, workspaceMode: "current" });
  expect(session.workspaceId).toBeUndefined();
  expect(session.worktreeCwd).toBeUndefined();
  expect(session.branch).toBeUndefined();
  expect(f.send).toHaveBeenCalledWith(expect.objectContaining({ cwd: f.root }));
  expect((await f.runtime.list()).map((workspace) => workspace.id)).toEqual([
    source.session.workspaceId,
  ]);
});

it("gives a reopened old Host row without workspaceMode an independent contextual workspace", async () => {
  const f = await fixture();
  await f.runtime.withOwner("test-owner", (owner) =>
    f.runtime.policy.update(
      {
        projectId: f.project.id,
        environmentId: f.store.environmentId,
        expectedRevision: 1,
        idempotencyKey: "contextual-worktree-policy",
        policy: {
          defaultMode: "worktree",
          root: join(f.root, "worktrees"),
          disk: { minimumFreeBytes: 1 },
        },
      },
      owner,
    ),
  );
  const baseCommit = f.git("rev-parse", "HEAD");
  // Seed the snapshot shape written by older Hosts, without passing through the
  // current create command (which stamps an explicit compatibility mode).
  await f.store.save(
    {
      projectId: f.project.id,
      revision: 1,
      status: "idle",
      updatedAt: 1,
      session: {
        id: "old-host-session",
        cwd: f.root,
        harness: "claude",
        model: "fixture",
        runtimeMode: "supervised",
        modelSettings: {},
        title: "Old Host conversation",
        blocks: [
          { id: "old-user", role: "user", text: "Existing legacy work" },
          { id: "old-reply", role: "assistant", text: "Legacy context to transfer" },
        ],
      },
    },
    { type: "test.old-host-snapshot" },
  );
  const store = new HostStore(join(f.root, "private", "host.db"));
  const send = vi.fn(async () => {});
  const legacySend = vi.fn(async () => {});
  const provider = {
    send,
    bind: () => {},
    stop: async () => {},
    cancel: async () => {},
    approve: () => {},
    answer: () => {},
  };
  const engine = new HostEngine(store, {
    codex: provider,
    claude: { ...provider, send: legacySend },
  });
  const runtime = createManagedWorkspaceRuntime(store, engine);
  cleanups.push(async () => {
    runtime.retention.stop();
    await engine.close();
    await store.close();
  });
  await runtime.recover();
  const source = await store.session("old-host-session");
  expect(source.session).not.toHaveProperty("workspaceMode");
  expect(source.session).not.toHaveProperty("workspaceId");
  const input = {
    sessionId: source.session.id,
    sourceBlockId: "old-reply",
    expectedRevision: source.revision,
    mode: "handoff",
    harness: "codex",
    model: "fixture",
    modelSettings: {},
  };
  const preview = await engine.previewContextual(input);
  vi.spyOn(runtime.registry, "prepare").mockRejectedValueOnce(
    new Error("Worktree creation unavailable"),
  );
  await expect(
    engine.command({
      ...input,
      type: "contextual",
      commandId: "failed-old-host-handoff",
      previewDigest: preview.digest,
    }),
  ).rejects.toThrow("Worktree creation unavailable");
  expect(await store.sessions()).toHaveLength(1);
  const destination = await engine.command({
    ...input,
    type: "contextual",
    commandId: "old-host-handoff",
    previewDigest: preview.digest,
  });
  const session = (await store.session(destination.sessionId)).session;
  expect(session.workspaceId).toBeTruthy();
  expect(session.cwd).not.toBe(f.root);
  expect(session.worktreeCwd).toBe(session.cwd);
  expect((await runtime.workspace(session.workspaceId!)).owner).toEqual({
    kind: "session",
    id: destination.sessionId,
  });
  expect(
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: session.cwd,
      encoding: "utf8",
      windowsHide: true,
    }).trim(),
  ).toBe(baseCommit);
  expect(send).not.toHaveBeenCalled();
  await engine.command({
    type: "send",
    commandId: "old-host-contextual-send",
    sessionId: destination.sessionId,
    text: "Continue the transferred work",
  });
  await engine.waitForRun(
    destination.sessionId,
    (await store.session(destination.sessionId)).runId,
  );
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ cwd: session.cwd }));
  expect(legacySend).not.toHaveBeenCalled();
  expect(await store.session(source.session.id)).toEqual(source);
  expect(f.git("rev-parse", "HEAD")).toBe(baseCommit);
});

it("recovers a native receipt saved before Host finalization after reconstructing its adapter", async () => {
  const f = await fixture({
    afterNativeReceiptSaved: async () => {
      throw new Error("simulated crash after native receipt");
    },
  });
  await f.runtime.recover();
  const { workspace } = await f.runtime.registry.prepare(f.request);
  const turn = {
    workspaceId: workspace.id,
    sessionId: "owned-session",
    userBlockId: "native-user",
    runId: "native-run",
    conversationRevision: 1,
  };
  await f.runtime.withOwner("native-device", async (owner) => {
    await f.runtime.nativeRewind.bindTurn(turn, owner);
    await f.runtime.nativeTurns.begin(turn, owner);
    writeFileSync(join(workspace.path, "source.txt"), "native changed\n");
    await f.runtime.nativeTurns.end(turn, owner);
    const conversation = { revision: 2, userBlockIds: [turn.userBlockId] };
    const plan = await f.runtime.nativeRewind.plan(
      {
        request: {
          workspaceId: workspace.id,
          sessionId: turn.sessionId,
          expectedRevision: workspace.revision,
          expectedConversationRevision: 2,
          direction: "rewind",
          userBlockId: turn.userBlockId,
        },
        conversation,
      },
      owner,
    );
    const request = {
      workspaceId: workspace.id,
      sessionId: turn.sessionId,
      expectedRevision: workspace.revision,
      expectedConversationRevision: 2,
      planToken: plan.token,
      idempotencyKey: "native-crash",
    };
    const prepared = await f.runtime.nativeRewind.prepare(
      { request, conversation, direction: "rewind" },
      owner,
    );
    await f.runtime.nativeRewind.apply(
      {
        operationId: prepared.operationId,
        request,
        direction: "rewind",
        transcriptRescueId: prepared.operationId,
      },
      owner,
    );
    await expect(
      f.runtime.nativeRewind.ack(
        { operationId: prepared.operationId, receipt: { revision: 3 } },
        owner,
      ),
    ).rejects.toThrow("simulated crash");
    await expect(f.runtime.assertWritable(workspace.id)).rejects.toThrow("recovery");
    const recovered = createManagedNativeRewind({
      ...f.runtime.rewind.options,
      authorize: async (candidate) => candidate === owner,
      isHostSession: async (id) => !!(await f.store.sessionAuthority(id)),
    });
    const status = await recovered.status({ operationId: prepared.operationId }, owner);
    expect(status).toMatchObject({
      phase: "complete",
      finalized: true,
      receipt: { conversationRevision: 3 },
    });
    await expect(f.runtime.assertWritable(workspace.id)).resolves.toBeUndefined();
    await expect(
      recovered.ack({ operationId: prepared.operationId, receipt: { revision: 3 } }, owner),
    ).resolves.toMatchObject({ acknowledged: true, finalized: true });
  });
}, 120_000);

it("recovers an interrupted materialization before enabling managed writes without replaying its request", async () => {
  const f = await fixture();
  const save = f.store.saveWorkspaceOperation.bind(f.store);
  let interrupted = false;
  const failure = vi
    .spyOn(f.store, "saveWorkspaceOperation")
    .mockImplementation(async (operation, phase) => {
      if (operation.kind === "create" && operation.phase === "materialized" && !interrupted) {
        interrupted = true;
        throw new Error("interrupted host");
      }
      await save(operation, phase);
    });
  await expect(f.runtime.registry.prepare(f.request)).rejects.toThrow("interrupted host");
  failure.mockRestore();
  const [planned] = await f.store.managedWorkspaces();
  expect(existsSync(planned.path)).toBe(true);
  await expect(f.runtime.assertWritable(planned.id)).rejects.toThrow("startup recovery");
  const before = f.git("rev-parse", "HEAD");
  const results = await f.runtime.recover();
  expect(results.filter((result) => result.error)).toEqual([]);
  const recovered = await f.runtime.get(planned.id);
  expect(recovered).toMatchObject({
    id: planned.id,
    path: planned.path,
    baseCommit: before,
    directoryState: "present",
    revision: 1,
  });
  await expect(f.runtime.assertWritable(planned.id)).resolves.toBeUndefined();
  expect((await f.runtime.registry.listOperations(planned.id))[0].phase).toBe("complete");
  expect(await f.runtime.registry.prepare(f.request)).toMatchObject({ workspace: recovered });
});

it("leaves a creation blocked before Git ran to its owner instead of retrying it during startup", async () => {
  // Boot retried such a creation every time under the repository Git lock and held the
  // Host's listen 20-90 s, only to fail again.
  const f = await fixture();
  await f.runtime.recover();
  vi.spyOn(workspaceRetention, "measureWorkspaceStorage").mockResolvedValueOnce(
    workspaceRetention.evaluateWorkspaceStorage(join(f.root, "worktrees"), {
      materializedBytes: 1,
      freeBytes: 0,
      sharedCacheBytes: null,
      recoveryBytes: null,
    }),
  );
  await expect(f.runtime.registry.prepare(f.request)).rejects.toThrow(
    "minimum free disk space not met",
  );
  const [operation] = await f.runtime.registry.listOperations();
  expect(operation).toMatchObject({ kind: "create", phase: "blocked", resumePhase: "registered" });
  // The next Host process: same data, fresh service graph.
  const store = new HostStore(join(f.root, "private", "host.db"));
  const engine = new HostEngine(store, {
    codex: {
      send: vi.fn(async () => {}),
      bind: () => {},
      stop: async () => {},
      cancel: async () => {},
      approve: () => {},
      answer: () => {},
    },
  });
  const boot = createManagedWorkspaceRuntime(store, engine);
  cleanups.push(async () => {
    boot.retention.stop();
    await engine.close();
    await store.close();
  });
  const retry = vi.spyOn(boot.registry, "recoverCreate");
  let release!: () => void;
  let held!: Promise<void>;
  await new Promise<void>((acquired) => {
    held = withHostGitMutation(
      f.root,
      () =>
        new Promise<void>((done) => {
          release = done;
          acquired();
        }),
    );
  });
  try {
    const results = await Promise.race([
      boot.recover(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("startup waited on the repository Git lock")), 10_000),
      ),
    ]);
    expect(retry).not.toHaveBeenCalled();
    expect(results).toEqual([
      {
        operationId: operation.id,
        error: expect.stringContaining("minimum free disk space not met"),
      },
    ]);
  } finally {
    release();
    await held;
  }
  // Still recorded, fenced and offered to the owner's cleanup.
  expect(await boot.registry.getOperation(operation.id)).toEqual(operation);
  await expect(boot.assertWritable(operation.workspaceId)).rejects.toThrow(/recovery/i);
  expect(await boot.abandonUnmaterializedCreate(operation.workspaceId, false)).toMatchObject({
    id: operation.workspaceId,
    directoryState: "blocked",
  });
  // One such record from November was still checked at every start weeks later.
  const later = Date.now() + 8 * 24 * 60 * 60_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => later);
  try {
    expect(await boot.recover()).toEqual([]);
  } finally {
    clock.mockRestore();
  }
  expect(retry).not.toHaveBeenCalled();
  expect(await boot.registry.getOperation(operation.id)).toMatchObject({ phase: "complete" });
  expect(await boot.get(operation.workspaceId)).toMatchObject({
    state: "abandoned",
    directoryState: "removed",
  });
}, 60_000);

it("accepts only transport-issued owner proof and fences every start while a workspace is reserved", async () => {
  const f = await fixture();
  await f.runtime.recover();
  const { workspace } = await f.runtime.registry.prepare(f.request);
  const request = {
    workspaceId: workspace.id,
    expectedRevision: workspace.revision,
    idempotencyKey: "pin",
    pinned: true,
  };
  await expect(
    f.runtime.registry.pin(request, { ownerId: "test-owner", authorizationId: "claimed" }),
  ).rejects.toThrow("owner");
  await f.runtime.withOwner("test-owner", (owner) => f.runtime.registry.pin(request, owner));
  const current = await f.runtime.get(workspace.id);
  const reservation = await f.runtime.activity.reserve({
    workspaceId: current.id,
    expectedRevision: current.revision,
    purpose: "removal",
    operationId: "reviewed-operation",
  });
  await expect(
    f.runtime.activity.start({ workspaceId: current.id, kind: "editor", ownerId: "owner" }),
  ).rejects.toThrow("reserved");
  await f.runtime.activity.release(reservation.id);
  const editor = await f.runtime.activity.start({
    workspaceId: current.id,
    kind: "editor",
    ownerId: "owner",
    dirtyBuffer: true,
  });
  await expect(
    f.runtime.activity.reserve({
      workspaceId: current.id,
      expectedRevision: current.revision,
      purpose: "rewind",
      operationId: "rewind",
    }),
  ).rejects.toThrow("use");
  await f.runtime.activity.stop(editor.id);
});

it("ignores old native turn bindings for three lightweight worktree sends", async () => {
  const f = await fixture();
  await f.runtime.recover();
  const { workspace } = await f.runtime.registry.prepare(f.request);
  const created = await f.engine.command({
    type: "create",
    commandId: "create",
    projectId: f.project.id,
    workspaceId: workspace.id,
    harness: "codex",
    model: "fixture",
    modelSettings: {},
    runtimeMode: "supervised",
  });
  const boundary = {
    workspaceId: workspace.id,
    sessionId: created.sessionId,
    runId: "stuck-run",
    userBlockId: "stuck-user",
    conversationRevision: 0,
  };
  await f.runtime.withOwner("native-device", (owner) =>
    f.runtime.nativeTurns.begin(boundary, owner),
  );
  await f.runtime.exactGitRewind.save(false);
  const begin = vi.spyOn(f.runtime.history, "begin");
  const end = vi.spyOn(f.runtime.history, "end");
  const activity = vi.spyOn(f.runtime.activity, "start");
  for (let turn = 0; turn < 3; turn++) {
    await f.engine.command({
      type: "send",
      commandId: `send-${turn}`,
      sessionId: created.sessionId,
      text: `turn ${turn}`,
    });
    await vi.waitFor(
      async () => expect((await f.store.session(created.sessionId)).status).toBe("idle"),
      { timeout: 10_000 },
    );
  }
  expect(f.send).toHaveBeenCalledTimes(3);
  expect(f.send.mock.calls.every(([input]) => input.cwd === workspace.path)).toBe(true);
  expect(begin).not.toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();
  expect(activity).not.toHaveBeenCalled();
  // The old binding remains available for explicit experimental recovery.
  await f.runtime.exactGitRewind.save(true);
  await f.runtime.withOwner("native-device", (owner) => f.runtime.nativeTurns.end(boundary, owner));
});

it("prevents a host provider from starting while the same managed session has a native turn in flight", async () => {
  const f = await fixture();
  await f.runtime.recover();
  const { workspace } = await f.runtime.registry.prepare(f.request);
  const created = await f.engine.command({
    type: "create",
    commandId: "host-create",
    projectId: f.project.id,
    workspaceId: workspace.id,
    harness: "codex",
    model: "fixture",
    modelSettings: {},
    runtimeMode: "supervised",
  });
  const boundary = {
    workspaceId: workspace.id,
    sessionId: created.sessionId,
    runId: "native-run",
    userBlockId: "native-user",
    conversationRevision: 0,
  };
  await f.runtime.withOwner("native-device", (owner) =>
    f.runtime.nativeTurns.begin(boundary, owner),
  );
  await f.engine.command({
    type: "send",
    commandId: "host-send",
    sessionId: created.sessionId,
    text: "must remain blocked",
  });
  await vi.waitFor(
    async () => expect((await f.store.session(created.sessionId)).status).not.toBe("running"),
    { timeout: 10_000 },
  );
  expect(f.send).not.toHaveBeenCalled();
  expect(JSON.stringify((await f.store.session(created.sessionId)).session.blocks)).toContain(
    "native provider",
  );
  await f.runtime.withOwner("native-device", (owner) => f.runtime.nativeTurns.end(boundary, owner));
});

/** A workspace prepared for a chat that was refused. Only an explicit retention pass removes it. */
async function preparedWorkspace(options: Parameters<typeof fixture>[0] = {}) {
  const f = await fixture(options);
  await f.runtime.recover();
  const { workspace } = await f.runtime.registry.prepare(f.request);
  const started = vi
    .spyOn(f.runtime.retention, "onLifecycle")
    .mockResolvedValue({ removed: [], blocked: [] });
  let creates = 0;
  return {
    ...f,
    workspace,
    started,
    release: () => f.runtime.turnHistory.releasePrepared("owned-session"),
    sweep: () => f.runtime.retention.run({ trigger: "startup" }),
    create: () =>
      f.engine.command({
        type: "create",
        commandId: `create-in-prepared-${creates++}`,
        projectId: f.project.id,
        workspaceId: workspace.id,
        harness: "codex",
        model: "fixture",
        runtimeMode: "supervised",
      }),
    gitIn: (...args: string[]) =>
      execFileSync("git", args, { cwd: workspace.path, encoding: "utf8", windowsHide: true }),
  };
}

it("removes a released workspace after a restart and keeps its branch", async () => {
  const f = await preparedWorkspace();
  const refusal = { code: "CONTEXT_CHANGED", delivery: "not-sent" };
  await f.release();
  await f.release();
  expect(f.started.mock.calls).toEqual([[f.workspace.id], [f.workspace.id]]);
  await expect(f.create()).rejects.toMatchObject(refusal);
  expect((await f.sweep()).removed).toEqual([f.workspace.id]);
  expect(existsSync(f.workspace.path)).toBe(false);
  expect(f.git("rev-parse", f.workspace.branchRef)).toBe(f.workspace.baseCommit);
  // The same request prepares the same workspace again, so it must still be refused clearly.
  expect((await f.runtime.registry.prepare(f.request)).workspace.id).toBe(f.workspace.id);
  await expect(f.create()).rejects.toMatchObject(refusal);
  expect(await f.store.sessions()).toEqual([]);
});

it("never releases a workspace that a retry used while the release was still checking", async () => {
  const f = await preparedWorkspace();
  let finish!: () => void;
  const git = new Promise<void>((resolve) => (finish = resolve));
  const resolvePolicy = f.runtime.policy.resolve.bind(f.runtime.policy);
  const checking = vi.spyOn(f.runtime.policy, "resolve").mockImplementationOnce(async (request) => {
    await git;
    return resolvePolicy(request);
  });
  const released = f.release();
  await vi.waitFor(() => expect(checking).toHaveBeenCalled());
  expect((await f.create()).sessionId).toBe("owned-session");
  finish();
  await released;
  expect(f.started).not.toHaveBeenCalled();
  expect((await f.sweep()).removed).toEqual([]);
  expect(existsSync(f.workspace.path)).toBe(true);
});

it("keeps a workspace that a crash left before its request was refused", async () => {
  const f = await preparedWorkspace();
  expect(await f.sweep()).toEqual({ removed: [], blocked: [] });
  expect(existsSync(f.workspace.path)).toBe(true);
  // `branchSession` turns this code into a refusal: the title in the request changed.
  await expect(f.runtime.registry.prepare({ ...f.request, slug: "renamed" })).rejects.toMatchObject(
    { code: "WORKSPACE_IDEMPOTENCY_CONFLICT" },
  );
  // A retry of the request still finds it.
  expect((await f.create()).sessionId).toBe("owned-session");
});

type Prepared = Awaited<ReturnType<typeof preparedWorkspace>>;
const changes: [string, (f: Prepared) => unknown][] = [
  ["a new file", (f) => writeFileSync(join(f.workspace.path, "new.txt"), "new\n")],
  ["a changed file", (f) => writeFileSync(join(f.workspace.path, "source.txt"), "changed\n")],
  [
    "an ignored file",
    (f) => {
      writeFileSync(join(f.root, ".git", "info", "exclude"), "*.local\n");
      writeFileSync(join(f.workspace.path, "shop.local"), "settings\n");
    },
  ],
  ["a commit", (f) => f.gitIn("commit", "-q", "--allow-empty", "-m", "work")],
  ["a chat", (f) => f.create()],
];

it.each(changes)("never releases a workspace with %s", async (name, change) => {
  const f = await preparedWorkspace();
  await change(f);
  await f.release();
  expect(f.started).not.toHaveBeenCalled();
  expect((await f.sweep()).removed).toEqual([]);
  expect(existsSync(f.workspace.path)).toBe(true);
  if (name !== "a chat") expect((await f.create()).sessionId).toBe("owned-session");
});

it.each(changes.filter(([name]) => name !== "a chat"))(
  "never removes a released workspace that got %s",
  async (_name, change) => {
    const f = await preparedWorkspace();
    await f.release();
    await change(f);
    expect((await f.sweep()).removed).toEqual([]);
    expect(existsSync(f.workspace.path)).toBe(true);
  },
);

it("keeps a pinned workspace, and one whose project never removes idle ones", async () => {
  const pinned = await preparedWorkspace();
  await pinned.runtime.withOwner("test-owner", (owner) =>
    pinned.runtime.registry.pin(
      {
        workspaceId: pinned.workspace.id,
        expectedRevision: pinned.workspace.revision,
        idempotencyKey: "pin-prepared",
        pinned: true,
      },
      owner,
    ),
  );
  const kept = await preparedWorkspace();
  await kept.runtime.withOwner("test-owner", (owner) =>
    kept.runtime.policy.update(
      {
        projectId: kept.project.id,
        environmentId: kept.store.environmentId,
        expectedRevision: 1,
        idempotencyKey: "keep-idle",
        policy: {
          root: join(kept.root, "worktrees"),
          disk: { minimumFreeBytes: 1 },
          retention: { idle: "never" },
        },
      },
      owner,
    ),
  );
  for (const f of [pinned, kept]) {
    await f.release();
    expect(f.started).not.toHaveBeenCalled();
    expect((await f.create()).sessionId).toBe("owned-session");
  }
});

it("keeps a released workspace that has activity, and allows a chat in it again", async () => {
  const f = await preparedWorkspace();
  await f.release();
  await f.runtime.registry.touchActivity(f.workspace.id);
  expect((await f.sweep()).removed).toEqual([]);
  expect((await f.create()).sessionId).toBe("owned-session");
});

it("finishes a removal that stopped after the directory was gone", async () => {
  const f = await preparedWorkspace({ withRemovalLease: (_path, run) => run(() => {}) });
  const update = f.runtime.registry.update.bind(f.runtime.registry);
  const stopped = vi.spyOn(f.runtime.registry, "update").mockImplementation(async (request) => {
    if (request.changes.directoryState === "removed") throw new Error("The Host stopped");
    return update(request);
  });
  await f.release();
  expect((await f.sweep()).removed).toEqual([]);
  expect(existsSync(f.workspace.path)).toBe(false);
  stopped.mockRestore();
  const [removal] = (await f.runtime.registry.listOperations(f.workspace.id)).filter(
    (operation) => operation.kind === "removal",
  );
  expect((await f.runtime.removal.recover(removal.id)).phase).toBe("complete");
  expect((await f.store.managedWorkspace(f.workspace.id))?.directoryState).toBe("removed");
});

it("closes a workspace without waiting for a busy retention pass", async () => {
  const f = await fixture();
  await f.runtime.recover();
  const workspace = (await f.runtime.registry.prepare(f.request)).workspace;
  // A startup or hourly pass that is still checking or deleting other worktrees.
  const queued = vi
    .spyOn(f.runtime.retention, "onLifecycle")
    .mockReturnValue(new Promise(() => {}));
  const closed = await f.runtime.registry.close({
    workspaceId: workspace.id,
    expectedRevision: workspace.revision,
    idempotencyKey: "close-while-retention-busy",
  });
  expect(closed.state).toBe("abandoned");
  expect(queued).toHaveBeenCalledWith(workspace.id);
});

it("lists managed workspaces and validates unmanaged sessions with a single store query across many projects", async () => {
  const f = await fixture();
  await f.runtime.recover();
  const extraBase = mkdtempSync(join(tmpdir(), "bycoda-many-projects-"));
  cleanups.push(async () => rmSync(extraBase, { recursive: true, force: true }));
  for (let i = 0; i < 12; i++) {
    const dir = join(extraBase, `proj-${i}`);
    mkdirSync(dir, { recursive: true });
    await f.store.addProject(dir, `Project ${i}`);
  }
  const spy = vi.spyOn(f.store, "managedWorkspaces");
  const listed = await f.runtime.list();
  expect(listed).toEqual([]);
  expect(spy).toHaveBeenCalledTimes(1);

  spy.mockClear();
  const session = await f.engine.command({
    type: "create",
    commandId: "unmanaged-create",
    projectId: f.project.id,
    harness: "codex",
    model: "fixture",
    runtimeMode: "supervised",
  });
  const stored = await f.store.session(session.sessionId);
  spy.mockClear();
  expect(await f.runtime.turnHistory.workspaceForSession(stored)).toBeNull();
  expect(spy).toHaveBeenCalledTimes(1);
});
