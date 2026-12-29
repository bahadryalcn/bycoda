import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { createHostServer } from "../server";
import { currentRequestTrace } from "../diagnostics/request-trace";
import { HostAuthorityFenceError } from "../storage/authority-fence";

const cleanups: Array<() => Promise<void>> = [];

/** A real Host over HTTP with a provider that never finishes a turn. */
async function setupHost(cleanups: Array<() => Promise<void>>) {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-sync-scopes-"));
  const projectDir = join(directory, "project");
  mkdirSync(projectDir);
  const store = new HostStore(join(directory, "host.db"));
  let finish = () => {};
  const engine = new HostEngine(store, {
    codex: {
      send: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
      stop: async () => finish(),
      cancel: async () => finish(),
      bind: vi.fn(),
      approve: () => {},
      answer: () => {},
    },
  });
  const project = await engine.openProject(projectDir);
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
    finish();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await server.closeResources();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, engine, project, call };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function hostedSession() {
  const s = await setupHost(cleanups);
  const created = await s.call("commands.dispatch", {
    type: "create",
    workspaceMode: "current",
    commandId: "scope-create",
    projectId: s.project.id,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  const sessionId = String(created.result.sessionId);
  return { s, sessionId };
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

it("answers an unchanged sessions.sync without a writer admission", async () => {
  const { s, sessionId } = await hostedSession();
  const first = (await s.call("sessions.sync", { sessionId })).result;
  // Credential cache expiry is time based and is not part of the read path being counted.
  vi.spyOn(s.store, "authenticated").mockResolvedValue(true);
  let writerAdmissions = 0;
  const scope = s.store.db.scope.bind(s.store.db) as typeof s.store.db.scope;
  vi.spyOn(s.store.db, "scope").mockImplementation(((...args: Parameters<typeof scope>) => {
    if (currentRequestTrace() && !s.store.db.ownsScope) writerAdmissions++;
    return scope(...args);
  }) as never);
  const next = await s.call("sessions.sync", {
    sessionId,
    revision: first.value.revision,
    sourceEpoch: first.value.sourceEpoch,
  });
  expect(next.result).toMatchObject({ kind: "unchanged", revision: first.value.revision });
  // Metadata reads run beside the writer; there is no transcript to keep coherent.
  expect(writerAdmissions).toBe(0);
});

it("reads session metadata while another scope holds the writer", async () => {
  const { s, sessionId } = await hostedSession();
  await s.store.flushAll();
  const expected = await s.store.sessionStateMetadata(sessionId);
  const entered = gate();
  const release = gate();
  const held = s.store.db.storeScope(async () => {
    entered.open();
    await release.opened;
  });
  await entered.opened;
  try {
    await expect(s.store.sessionReadMetadata(sessionId)).resolves.toMatchObject({
      projectId: expected?.projectId,
      revision: expected?.revision,
      status: expected?.status,
    });
  } finally {
    release.open();
    await held;
  }
});

it.each(["sessionReminders.list", "desktop.nearby.list", "epics.list"])(
  "answers %s while another scope holds the writer",
  async (method) => {
    const s = await setupHost(cleanups);
    await s.store.db.prepare("UPDATE devices SET management=1").run();
    // The first call creates what the service keeps, which does need the writer.
    const expected = await s.call(method);
    expect(expected.error).toBeUndefined();
    const entered = gate();
    const release = gate();
    const held = s.store.db.storeScope(async () => {
      entered.open();
      await release.opened;
    });
    await entered.opened;
    try {
      await expect(s.call(method)).resolves.toEqual(expected);
    } finally {
      release.open();
      await held;
    }
  },
);

it("never shows uncommitted state and shows it once committed", async () => {
  const { s, sessionId } = await hostedSession();
  await s.store.flushAll();
  const current = await s.store.session(sessionId);
  const entered = gate();
  const release = gate();
  const write = s.store.transaction(async () => {
    await s.store.save(
      { ...current, revision: current.revision + 1 },
      { type: "scope-test" },
      {
        deferred: true,
      },
    );
    entered.open();
    await release.opened;
  });
  await entered.opened;
  try {
    expect((await s.store.sessionReadMetadata(sessionId))?.revision).toBe(current.revision);
  } finally {
    release.open();
    await write;
  }
  expect((await s.store.sessionReadMetadata(sessionId))?.revision).toBe(current.revision + 1);
});

it("keeps an unwritten value visible while its checkpoint is being written", async () => {
  const { s, sessionId } = await hostedSession();
  await s.store.flushAll();
  const current = await s.store.session(sessionId);
  await s.store.save(
    { ...current, revision: current.revision + 1 },
    { type: "scope-test" },
    {
      deferred: true,
    },
  );
  const entered = gate();
  const release = gate();
  const target = s.store as unknown as { writeJournal(...args: unknown[]): Promise<void> };
  const writeJournal = target.writeJournal.bind(s.store);
  target.writeJournal = async (...args) => {
    entered.open();
    await release.opened;
    return writeJournal(...args);
  };
  const flushed = s.store.flushAll();
  await entered.opened;
  try {
    expect((await s.store.sessionReadMetadata(sessionId))?.revision).toBe(current.revision + 1);
  } finally {
    release.open();
    await flushed;
  }
  expect((await s.store.sessionReadMetadata(sessionId))?.revision).toBe(current.revision + 1);
});

it("rejects a stale authority generation on the read path", async () => {
  const { s, sessionId } = await hostedSession();
  await s.store.flushAll();
  await s.store.db
    .prepare("INSERT INTO host_authority_heads VALUES (?, ?, ?, ?, ?)")
    .run(s.store.environmentId, sessionId, 2, "scope-test", "host-active");
  await expect(s.store.assertAuthorityRead(sessionId, 1)).rejects.toBeInstanceOf(
    HostAuthorityFenceError,
  );
  await expect(s.store.assertAuthorityRead(sessionId, 2)).resolves.toBe(true);
});
