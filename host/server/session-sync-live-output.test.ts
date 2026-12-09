import { afterEach, expect, it, vi } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import type { HostProvider } from "../providers/providers";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { createHostServer } from "../server";
import { RECOVERY_REVISION_GAP } from "../storage/session-revision";
import { createSessionListRuntime } from "./session-list";

vi.mock("../git/git-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../git/git-actions")>()),
  branchCache: { get: async () => "main", subscribeInvalidation: () => () => undefined },
}));

// `sessions.sync` answers "unchanged" from the session's revision metadata alone, and the
// session list caches filtered lists and source keys, while live tool output moves the
// in-memory revision without writing SQLite. Both must follow the in-memory state, or a client
// at the last written revision would miss the live output.

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Turn = { onEvent: (event: HarnessEvent) => void; finish: () => void };

function provider(turns: Turn[]): HostProvider {
  const finishAll = async () => {
    for (const turn of turns) turn.finish();
  };
  return {
    send: vi.fn(
      (input: { onEvent: (event: HarnessEvent) => void }) =>
        new Promise<void>((resolve) => {
          turns.push({ onEvent: input.onEvent, finish: resolve });
        }),
    ),
    stop: finishAll,
    cancel: finishAll,
    bind: vi.fn(),
    approve: () => {},
    answer: () => {},
  } as unknown as HostProvider;
}

/** A real Host over HTTP on `store`. */
async function serve(store: HostStore, codex: HostProvider) {
  const engine = new HostEngine(store, { codex });
  await engine.ready;
  const server = await createHostServer(engine, ["codex"]);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc`;
  const device = await store.issueDevice("Laptop");
  const call = async (method: string, params: unknown = {}) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${device.token}` },
      body: JSON.stringify({ version: 1, environmentId: store.environmentId, method, params }),
    });
    return (await response.json()) as { result?: any; error?: string };
  };
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await server.closeResources();
    await engine.close();
    await store.close();
  });
  return { engine, call };
}

const storedRevision = async (store: HostStore, id: string) =>
  Number(
    (
      await store.db.scope(() =>
        store.db.prepare("SELECT revision FROM session_state WHERE id=?").get(id),
      )
    )?.revision,
  );

const output = (detail: string, status = "in_progress"): HarnessEvent => ({
  type: "tool.updated",
  callId: "cmd",
  kind: "execute",
  detail,
  status,
});

it("never answers unchanged to a client behind live output, before or after a crash", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-sync-live-output-"));
  cleanups.push(async () => rmSync(directory, { recursive: true, force: true }));
  const projectDir = join(directory, "project");
  mkdirSync(projectDir);
  const store = new HostStore(join(directory, "host.db"));
  const turns: Turn[] = [];
  const host = await serve(store, provider(turns));
  const project = await host.engine.openProject(projectDir);
  const created = await host.call("commands.dispatch", {
    type: "create",
    workspaceMode: "current",
    commandId: "live-create",
    projectId: project.id,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  const sessionId = String(created.result.sessionId);
  await host.call("commands.dispatch", {
    type: "send",
    commandId: "live-send",
    sessionId,
    text: "Run the tests",
  });
  await vi.waitFor(() => expect(turns).toHaveLength(1));
  turns[0].onEvent({
    type: "tool.started",
    callId: "cmd",
    title: "pnpm test",
    kind: "execute",
    status: "in_progress",
  });
  await vi.waitFor(async () =>
    expect(
      (await store.session(sessionId)).session.blocks.some((block) => block.tool?.callId === "cmd"),
    ).toBe(true),
  );
  await store.flushAll();
  const persisted = await storedRevision(store, sessionId);
  const first = (await host.call("sessions.sync", { sessionId })).result;
  const epoch = first.value.sourceEpoch;
  expect(first.value.revision).toBe(persisted);

  let text = "";
  for (let index = 0; index < 20; index++) {
    text += `${index ? "\n" : ""}line ${index}`;
    turns[0].onEvent(output(text));
  }
  await vi.waitFor(async () =>
    expect(
      (await store.session(sessionId)).session.blocks.find((block) => block.tool?.callId === "cmd")
        ?.tool?.detail,
    ).toBe(text),
  );
  const live = (await store.session(sessionId)).revision;
  // The live output lives in memory only: SQLite still holds the client's revision.
  expect(live).toBeGreaterThan(persisted);
  expect(await storedRevision(store, sessionId)).toBe(persisted);

  const behind = (
    await host.call("sessions.sync", { sessionId, revision: persisted, sourceEpoch: epoch })
  ).result;
  expect(behind.kind).not.toBe("unchanged");
  expect(JSON.stringify(behind)).toContain(`line 19`);
  const current = (
    await host.call("sessions.sync", { sessionId, revision: live, sourceEpoch: epoch })
  ).result;
  expect(current).toMatchObject({ kind: "unchanged", revision: live });

  // The crash image: SQLite as it stands while the output exists only in memory.
  const crashed = mkdtempSync(join(tmpdir(), "bycoda-sync-live-output-crash-"));
  cleanups.push(async () => rmSync(crashed, { recursive: true, force: true }));
  for (const name of readdirSync(directory))
    if (name.startsWith("host.db") && statSync(join(directory, name)).isFile())
      copyFileSync(join(directory, name), join(crashed, name));
  const reopened = new HostStore(join(crashed, "host.db"));
  const restarted = await serve(reopened, provider([]));
  const recovered = await reopened.session(sessionId);
  expect(recovered.status).toBe("interrupted");
  expect(recovered.revision).toBe(persisted + RECOVERY_REVISION_GAP);
  const fresh = (await restarted.call("sessions.sync", { sessionId })).result;
  // A client holding either pre-crash revision, even with the new source epoch, reloads.
  for (const revision of [persisted, live]) {
    for (const sourceEpoch of [epoch, fresh.value.sourceEpoch]) {
      const answer = (await restarted.call("sessions.sync", { sessionId, revision, sourceEpoch }))
        .result;
      expect(answer.kind).not.toBe("unchanged");
      expect(JSON.stringify(answer)).not.toContain("line 19");
    }
  }
  expect(
    (
      await restarted.call("sessions.sync", {
        sessionId,
        revision: recovered.revision,
        sourceEpoch: fresh.value.sourceEpoch,
      })
    ).result,
  ).toMatchObject({ kind: "unchanged", revision: recovered.revision });
  turns[0].finish();
});

it("keeps session list caches and change polls following a command's live output", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-list-live-output-"));
  cleanups.push(async () => rmSync(directory, { recursive: true, force: true }));
  const projectDir = join(directory, "project");
  mkdirSync(projectDir);
  const store = new HostStore(join(directory, "host.db"));
  const turns: Turn[] = [];
  const host = await serve(store, provider(turns));
  const project = await host.engine.openProject(projectDir);
  let lists!: Awaited<ReturnType<typeof createSessionListRuntime>>;
  await createSessionListRuntime(
    {
      engine: { store },
      desktop: { samePath: (a: string, b: string) => a === b, pathKey: (path: string) => path },
      tasks: { changeEtag: async () => "tasks" },
      providers: [],
      pullRequestWatches: { sessionPullRequests: () => new Map() },
    } as never,
    (value) => {
      lists = value;
    },
  );
  const created = await host.call("commands.dispatch", {
    type: "create",
    workspaceMode: "current",
    commandId: "list-create",
    projectId: project.id,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  const sessionId = String(created.result.sessionId);
  await host.call("commands.dispatch", {
    type: "send",
    commandId: "list-send",
    sessionId,
    text: "Run the tests",
  });
  await vi.waitFor(() => expect(turns).toHaveLength(1));
  turns[0].onEvent({
    type: "tool.started",
    callId: "cmd",
    title: "pnpm test",
    kind: "execute",
    status: "in_progress",
  });
  await vi.waitFor(async () =>
    expect(
      (await store.session(sessionId)).session.blocks.some((block) => block.tool?.callId === "cmd"),
    ).toBe(true),
  );
  await store.flushAll();
  const row = async () =>
    (await lists.projectSessionList(project.id)).list.find((entry) => entry.id === sessionId);
  expect((await row())?.status).toBe("running");
  const sourceKey = await lists.sessionSourceKey(sessionId);
  const stream = store.versions.session(sessionId, false);
  const activity = (await store.session(sessionId)).runActivity?.lastActivityAt ?? 0;
  await new Promise((resolve) => setTimeout(resolve, 20));

  let text = "";
  for (let index = 0; index < 10; index++) {
    text += `${index ? "\n" : ""}line ${index}`;
    turns[0].onEvent(output(text));
  }
  // The session stream's change poll wakes on live output, and the activity it reads advances,
  // although nothing reached SQLite.
  await vi.waitFor(() => expect(store.versions.session(sessionId, false)).not.toBe(stream));
  await vi.waitFor(async () =>
    expect((await store.session(sessionId)).runActivity?.lastActivityAt ?? 0).toBeGreaterThan(
      activity,
    ),
  );
  expect(await storedRevision(store, sessionId)).toBeLessThan(
    (await store.session(sessionId)).revision,
  );
  // The list still shows the command running; the source key depends on identity only.
  expect((await row())?.status).toBe("running");
  expect(await lists.sessionSourceKey(sessionId)).toBe(sourceKey);

  // The end of the turn moves the cached, filtered list on.
  turns[0].onEvent(output(`${text}\ndone`, "completed"));
  turns[0].finish();
  await vi.waitFor(async () => expect((await row())?.status).not.toBe("running"));
  expect(await lists.sessionSourceKey(sessionId)).toBe(sourceKey);
});
