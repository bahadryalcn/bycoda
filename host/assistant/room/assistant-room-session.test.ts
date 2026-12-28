import { afterEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../../store";
import { HostEngine } from "../../engine";
import { writerWorkspaces } from "../../workspaces/writer-workspaces.test-support";
import { executeRoomSessionAction, validateRoomSessionAction } from "./assistant-room-session";
import {
  callRoomSessionFollow,
  describeRoomSessionFollowTool,
  isRoomSessionFollowAction,
} from "./assistant-room-follow";
import type { SendTurnInput } from "../../../src/integrations/harness/core/types";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "room-host-session-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: directory, windowsHide: true, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  writeFileSync(join(directory, "file.txt"), "Fixture\n");
  git("add", "file.txt");
  git("commit", "-q", "-m", "Fixture");
  const store = new HostStore(join(directory, "host.db"));
  const project = await store.addProject(directory, "Fixture");
  const started = Promise.withResolvers<SendTurnInput>(),
    finished = Promise.withResolvers<void>();
  const provider = {
    send: vi.fn(async (input: SendTurnInput) => {
      started.resolve(input);
      await finished.promise;
    }),
    cancel: vi.fn(async () => {
      finished.resolve();
    }),
    stop: vi.fn(async () => {
      finished.resolve();
    }),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const engine = new HostEngine(store, { codex: provider });
  vi.spyOn(engine.checkpoints, "begin").mockResolvedValue(undefined);
  vi.spyOn(engine.checkpoints, "finish").mockResolvedValue();
  await writerWorkspaces(directory, async (id) => (await store.project(id)).cwd).attachEngine(
    engine,
  );
  const source = {
    kind: "assistant-thread" as const,
    threadId: "real-room",
    projectId: project.id,
    name: "Assistant",
  };
  let allowed = true;
  const call = (
    action: Parameters<typeof executeRoomSessionAction>[0],
    input: Record<string, unknown>,
  ) => executeRoomSessionAction(action, input, source, async () => allowed, store, engine);
  cleanups.push(async () => {
    finished.resolve();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    store,
    engine,
    source,
    provider,
    started,
    finished,
    call,
    revoke: () => {
      allowed = false;
    },
  };
}
const create = {
  requestId: "create",
  harness: "codex",
  model: "codex:fixture",
  modelSettings: {},
  runtimeMode: "supervised",
};
it("keeps an accepted Host run independent from the released Room request permit", async () => {
  const f = await fixture();
  const created = await f.call("sessions.create", create);
  const session = await f.store.session(created.sessionId);
  const providerGate = Promise.withResolvers<void>();
  f.engine.beforeProviderTurn = async () => {
    await providerGate.promise;
  };
  let permit = true;
  const receipt = await f.store.db.withAuthorization(
    async () => permit,
    () =>
      f.call("sessions.submit", {
        requestId: "delayed-provider",
        sessionId: created.sessionId,
        expectedRevision: session.revision,
        text: "Accepted background work",
      }),
  );
  permit = false;
  providerGate.resolve();
  const input = await f.started.promise;
  input.onEvent({ type: "message.delta", text: "Finished after Room permit ended." });
  input.onEvent({ type: "message.completed" });
  f.finished.resolve();
  await f.engine.waitForRun(created.sessionId, receipt.runId);
  const settled = await f.store.session(created.sessionId);
  expect(settled.status).toBe("idle");
  expect(
    settled.session.blocks.some((block) => block.text === "Finished after Room permit ended."),
  ).toBe(true);
});
it("finds a creation that was accepted before its project was merged", async () => {
  const f = await fixture();
  const created = await f.call("sessions.create", create);
  const old = { id: f.source.projectId, cwd: "/old" };
  f.source.projectId = "survivor";
  vi.spyOn(f.store, "mergedProjects").mockImplementation((id) => (id === "survivor" ? [old] : []));
  expect(await f.call("sessions.create", create)).toMatchObject({ sessionId: created.sessionId });
  expect(await f.store.sessions()).toHaveLength(1);
});
it("creates unsent Host sessions and transfers one reviewed submit to the exact canonical run", async () => {
  const f = await fixture();
  const created = await f.call("sessions.create", create);
  expect(f.provider.send).not.toHaveBeenCalled();
  const session = await f.store.session(created.sessionId);
  expect(session.session.blocks).toEqual([]);
  const result = await f.call("sessions.submit", {
    requestId: "submit",
    sessionId: created.sessionId,
    expectedRevision: session.revision,
    text: "Explicit work",
  });
  expect(result).toMatchObject({ state: "accepted", sessionId: created.sessionId });
  const input = await f.started.promise;
  expect(input.text).toContain("Explicit work");
  expect(f.provider.send).toHaveBeenCalledOnce();
  const saved = await f.store.session(created.sessionId);
  expect(saved.session.blocks.find((block) => block.role === "user")?.author).toMatchObject({
    kind: "assistant-room",
    threadId: "real-room",
    operationId: "submit",
  });
  expect(
    await f.call("sessions.submit.status", {
      sessionId: created.sessionId,
      submissionId: "submit",
    }),
  ).toMatchObject({ state: "accepted", runId: result.runId });
  expect(
    await f.call("sessions.submit.status", {
      sessionId: created.sessionId,
      submissionId: "unknown",
    }),
  ).toMatchObject({ state: "unknown" });
  await expect(
    f.call("sessions.stop", {
      requestId: "wrong-stop",
      sessionId: created.sessionId,
      runId: "different",
    }),
  ).rejects.toThrow("finished or replaced turn");
  await f.call("sessions.stop", {
    requestId: "stop",
    sessionId: created.sessionId,
    runId: saved.runId,
  });
  await vi.waitFor(() => expect(f.provider.cancel).toHaveBeenCalledOnce());
  expect(
    await f.call("sessions.submit.status", { sessionId: created.sessionId, submissionId: "stop" }),
  ).toMatchObject({ state: "unknown" });
  expect(
    await f.call("sessions.submit.status", {
      sessionId: created.sessionId,
      submissionId: "create",
    }),
  ).toMatchObject({ state: "unknown" });
});
it("rejects changed revisions, drafts and revoked Room authority before submit", async () => {
  const f = await fixture();
  const created = await f.call("sessions.create", create);
  const session = await f.store.session(created.sessionId);
  const submit = {
    requestId: "submit",
    sessionId: created.sessionId,
    expectedRevision: session.revision + 1,
    text: "Explicit work",
  };
  await expect(f.call("sessions.submit", submit)).rejects.toThrow("conversation changed");
  await f.engine.command({
    type: "draft",
    commandId: "owner-draft",
    sessionId: created.sessionId,
    text: "Owner draft",
  });
  const drafted = await f.store.session(created.sessionId);
  await expect(
    // A requestId is an idempotency key: the rejected first attempt already consumed "submit".
    f.call("sessions.submit", {
      ...submit,
      requestId: "draft-submit",
      expectedRevision: drafted.revision,
    }),
  ).rejects.toThrow("unsent draft");
  f.revoke();
  await expect(f.call("sessions.create", { ...create, requestId: "revoked" })).rejects.toThrow(
    "authority revoked",
  );
  expect(f.provider.send).not.toHaveBeenCalled();
});
it("retains strict request identity and forbids hidden first turns or forged author fields", () => {
  expect(() =>
    validateRoomSessionAction(
      "sessions.create",
      { ...create, firstTurn: { text: "Hidden send" } },
      "create",
    ),
  ).toThrow();
  expect(() =>
    validateRoomSessionAction(
      "sessions.submit",
      {
        requestId: "x",
        sessionId: "s",
        expectedRevision: 0,
        text: "work",
        author: { kind: "owner" },
      },
      "x",
    ),
  ).toThrow();
  expect(() => validateRoomSessionAction("sessions.create", create, "different")).toThrow(
    "identity changed",
  );
});
it("follows the session a Room submit starts as the assistant's own work, never a create or a refused submit", async () => {
  const f = await fixture();
  const follow = vi.fn(async () => undefined);
  const run = (input: Record<string, unknown>, action: "sessions.create" | "sessions.submit") =>
    executeRoomSessionAction(action, input, f.source, async () => true, f.store, f.engine, follow);
  const created = await run(create, "sessions.create");
  // An unsent create starts no work.
  expect(follow).not.toHaveBeenCalled();
  const session = await f.store.session(created.sessionId);
  await expect(
    run(
      { requestId: "stale", sessionId: created.sessionId, expectedRevision: 99, text: "Work" },
      "sessions.submit",
    ),
  ).rejects.toThrow();
  expect(follow).not.toHaveBeenCalled();
  await run(
    {
      requestId: "go",
      sessionId: created.sessionId,
      expectedRevision: session.revision,
      text: "Work",
    },
    "sessions.submit",
  );
  expect(follow).toHaveBeenCalledExactlyOnceWith({
    kind: "session",
    id: created.sessionId,
    projectId: f.source.projectId,
    title: session.session.title,
    threadId: "real-room",
    requestedBy: "assistant",
    notify: "done-and-attention",
  });
  // A follow failure never fails accepted work.
  const failing = vi.fn(async () => {
    throw new Error("follow store down");
  });
  f.finished.resolve();
  await f.engine.waitForRun(created.sessionId, (await f.store.session(created.sessionId)).runId!);
  const next = await f.store.session(created.sessionId);
  await expect(
    executeRoomSessionAction(
      "sessions.submit",
      {
        requestId: "again",
        sessionId: created.sessionId,
        expectedRevision: next.revision,
        text: "More",
      },
      f.source,
      async () => true,
      f.store,
      f.engine,
      failing,
    ),
  ).resolves.toMatchObject({ state: "accepted" });
  expect(failing).toHaveBeenCalledOnce();
});
it("still follows an accepted submit when Room authority ends before its acknowledgement", async () => {
  const f = await fixture();
  const created = await f.call("sessions.create", create);
  const session = await f.store.session(created.sessionId);
  let allowed = true;
  const original = f.engine.withCommandAdmission.bind(f.engine);
  // The voice call closes the instant the Host durably accepts the run.
  vi.spyOn(f.engine, "withCommandAdmission").mockImplementation((admission, run) =>
    original(
      {
        ...admission,
        onAccepted: async (receipt) => {
          await admission.onAccepted?.(receipt);
          allowed = false;
        },
      },
      run,
    ),
  );
  const follow = vi.fn(async () => undefined);
  await expect(
    executeRoomSessionAction(
      "sessions.submit",
      {
        requestId: "closing-voice",
        sessionId: created.sessionId,
        expectedRevision: session.revision,
        text: "Keep working after I hang up",
      },
      f.source,
      async () => allowed,
      f.store,
      f.engine,
      follow,
    ),
  ).rejects.toThrow("authority revoked");
  // The run was accepted and keeps going; the owner must still hear when it finishes.
  await f.started.promise;
  expect(follow).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "session", id: created.sessionId, requestedBy: "assistant" }),
  );
});
it("follows and unfollows a project session on the owner's request without native review", async () => {
  const follow = vi.fn(async () => undefined);
  const unfollow = vi.fn(async () => true);
  const call = (action: string, input: Record<string, unknown>, permit = true, projectId = "p") =>
    callRoomSessionFollow(
      { follow, unfollow },
      { action, input, threadId: "thread", projectId },
      async () => permit,
    );
  expect(isRoomSessionFollowAction("sessions.follow")).toBe(true);
  expect(isRoomSessionFollowAction("sessions.submit")).toBe(false);
  expect(describeRoomSessionFollowTool("sessions.follow")).toContain("followed automatically");
  expect(await call("sessions.follow", { sessionId: "s1" })).toEqual({
    following: true,
    sessionId: "s1",
  });
  expect(follow).toHaveBeenCalledWith("p", "s1", { requestedBy: "owner", threadId: "thread" });
  expect(await call("sessions.unfollow", { sessionId: "s1" })).toEqual({
    removed: true,
    sessionId: "s1",
  });
  expect(unfollow).toHaveBeenCalledWith("p", "s1");
  await expect(call("sessions.follow", { sessionId: "" })).rejects.toThrow();
  await expect(call("sessions.follow", { sessionId: "s1", extra: 1 })).rejects.toThrow();
  await expect(call("sessions.follow", { sessionId: "s1" }, false)).rejects.toThrow("revoked");
  await expect(call("sessions.follow", { sessionId: "s1" }, true, "")).rejects.toThrow("project");
});
