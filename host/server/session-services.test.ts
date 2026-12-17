import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { storeInlineVisual } from "../conversation/inline-visual-store";
import { SessionReadError } from "../domains/sessions/read-errors";
import { HostEngine } from "../engine";
import { createHostServer } from "../server";
import { RevisionWaits } from "../storage/revisionWait";
import { SyncTransfers } from "../sync/sync-transfer";
import { TranscriptPages } from "../sessions/transcriptPage";
import { HostStore } from "../store";
import { createSessionServicesRuntime } from "./session-services";

const cleanups: Array<() => Promise<void>> = [];

function removeTempDir(directory: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      rmSync(directory, { recursive: true, force: true });
      return;
    } catch {
      if (attempt === 4) return;
    }
  }
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

async function seedSession(
  engine: HostEngine,
  store: HostStore,
  projectId: string,
  commandId: string,
  visual: Awaited<ReturnType<typeof storeInlineVisual>>,
) {
  const created = await engine.command({
    type: "create",
    workspaceMode: "current",
    commandId,
    projectId,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  });
  const sessionId = String(created.sessionId);
  const current = await store.session(sessionId);
  const revision = current.revision + 1;
  await store.save(
    {
      ...current,
      revision,
      status: "idle",
      session: {
        ...current.session,
        blocks: [
          { id: "u1", role: "user", text: "prompt", durationMs: 45_000 },
          { id: "a1", role: "assistant", text: "answer" },
          { id: "v1", role: "tool", text: "", inlineVisual: visual },
        ],
      },
      blockRevisions: { u1: revision, a1: revision, v1: revision },
    },
    { type: "session-services-test" },
  );
  await store.flushAll();
  return { sessionId, revision };
}

async function setupWiredSessionServices() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-services-"));
  const projectDir = join(directory, "project");
  mkdirSync(projectDir);
  const store = new HostStore(join(directory, "host.db"));
  await store.ready;
  const engine = new HostEngine(store, {
    codex: {
      send: vi.fn(async () => {}),
      stop: async () => {},
      cancel: async () => {},
      bind: vi.fn(),
      approve: () => {},
      answer: () => {},
    },
  });
  const project = await engine.openProject(projectDir);
  const visual = await storeInlineVisual(dirname(store.attachmentDir), {
    title: "Latency chart",
    html: "<p>Latency</p>",
    height: 180,
  });
  const { sessionId, revision } = await seedSession(
    engine,
    store,
    project.id,
    "wired-create",
    visual,
  );

  let currentEpoch = "epoch-1";
  const transcriptPages = new TranscriptPages();
  const transfers = new SyncTransfers();
  const revisionWaits = new RevisionWaits(8, store.changes);
  const runtime = createSessionServicesRuntime({
    namedProjects: async () => [],
    desktop: {} as never,
    engine,
    projectSessionList: async () => ({ list: [], bytes: 2, etag: "etag" }),
    readSessionView: (id) => store.session(id),
    transcriptPages,
    transfers,
    revisionWaits,
    sessionSourceEpoch: async () => currentEpoch,
    queueSessionKnown: async () => "idle",
    sessionQueues: {} as never,
    attachmentOwnership: {} as never,
    localSessionReference: async () => undefined,
    mcpHub: { warmProject: vi.fn() },
  });

  cleanups.push(async () => {
    await engine.close();
    await store.close();
    removeTempDir(directory);
  });

  return {
    store,
    engine,
    project,
    sessionId,
    revision,
    visual,
    transcriptPages,
    sessionService: runtime.sessionService,
    setEpoch: (next: string) => {
      currentEpoch = next;
    },
  };
}

async function setupWiredHttpServer() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-services-http-"));
  const projectDir = join(directory, "project");
  mkdirSync(projectDir);
  const store = new HostStore(join(directory, "host.db"));
  await store.ready;
  const engine = new HostEngine(store, {
    codex: {
      send: vi.fn(async () => {}),
      stop: async () => {},
      cancel: async () => {},
      bind: vi.fn(),
      approve: () => {},
      answer: () => {},
    },
  });
  const project = await engine.openProject(projectDir);
  const visual = await storeInlineVisual(dirname(store.attachmentDir), {
    title: "HTTP chart",
    html: "<p>HTTP</p>",
    height: 160,
  });
  const { sessionId, revision } = await seedSession(
    engine,
    store,
    project.id,
    "http-create",
    visual,
  );

  const server = await createHostServer(engine, ["codex"]);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc`;
  const device = await store.issueDevice("Laptop");

  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await server.closeResources();
    await engine.close();
    await store.close();
    removeTempDir(directory);
  });

  return { store, sessionId, revision, visual, url, token: device.token };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it("defers only absent temporary images on remote pages and full sync without changing stored history", async () => {
  const { store, sessionId, sessionService } = await setupWiredSessionServices();
  const source = await store.session(sessionId);
  const temp = join(tmpdir(), "bycoda-attachments");
  const files = Array.from({ length: 9 }, (_, i) => ({
    id: crypto.randomUUID(),
    name: "image.png",
    size: 3,
    kind: "image" as const,
    mimeType: "image/png",
    path: join(temp, `${sessionId}-${i}-image.png`),
  }));
  const revision = source.revision + 1;
  await store.save(
    {
      ...source,
      revision,
      session: {
        ...source.session,
        blocks: [{ id: "images", role: "user", text: "", attachments: files }],
      },
      blockRevisions: { images: revision },
    },
    { type: "session-services-test" },
  );
  const context = { authorized: async () => true };
  const params = { sessionId, preview: true, digests: true };
  const page = await sessionService.page(params, context);
  const full = await sessionService.sync(params, context);
  for (const sync of [page.sync, full]) {
    if (sync.kind !== "snapshot") throw new Error("Expected snapshot");
    const projected = sync.value.session.blocks[0]!.attachments!;
    expect(projected).toHaveLength(9);
    for (const file of projected) {
      expect(file.deferPreview).toBe(true);
      expect(file.path).toBeUndefined();
    }
  }
  const delta = await sessionService.sync(
    {
      ...params,
      partial: true,
      loadedBlockIds: ["images"],
      revision: source.revision,
      sourceEpoch: "epoch-1",
    },
    context,
  );
  if (delta.kind !== "delta") throw new Error("Expected delta");
  expect(delta.blocks[0]!.attachments![0]!.deferPreview).toBe(true);
  expect(delta.blocks[0]!.attachments![0]!.path).toBeUndefined();
  expect((await store.session(sessionId)).session.blocks[0]!.attachments).toEqual(files);
  mkdirSync(store.attachmentDir, { recursive: true });
  writeFileSync(join(store.attachmentDir, files[0]!.id), "png");
  const restored = await sessionService.page({ ...params, revision }, context);
  if (restored.sync.kind !== "snapshot" || page.sync.kind !== "snapshot")
    throw new Error("Expected snapshot");
  expect(restored.sync.value.head).toEqual(page.sync.value.head);
  expect(restored.sync.value.session.blocks[0]!.attachments![0]!.deferPreview).toBeUndefined();
  expect(restored.sync.value.session.blocks[0]!.attachments![1]!.deferPreview).toBe(true);
});

describe("wired session services cancellation", () => {
  type FivePath = "page" | "block" | "attachmentView" | "inlineVisual" | "workedTime";

  function invokeWired(
    f: Awaited<ReturnType<typeof setupWiredSessionServices>>,
    path: FivePath,
    context: { authorized: () => Promise<boolean>; signal?: AbortSignal },
  ) {
    switch (path) {
      case "page":
        return f.sessionService.page(
          { sessionId: f.sessionId, revision: f.revision, preview: true },
          context,
        );
      case "block":
        return f.sessionService.block(
          { sessionId: f.sessionId, blockId: "a1", revision: f.revision },
          context,
        );
      case "attachmentView":
        return f.sessionService.attachmentView(f.sessionId, context);
      case "inlineVisual":
        return f.sessionService.inlineVisual({ sessionId: f.sessionId, id: f.visual.id }, context);
      case "workedTime":
        return f.sessionService.workedTime({ sessionId: f.sessionId }, context);
    }
  }

  it.each(["page", "block", "attachmentView", "inlineVisual", "workedTime"] as const)(
    "interrupts a 120ms queued HostStore read on %s when aborted after 10ms",
    async (path) => {
      const f = await setupWiredSessionServices();
      const entered = gate();
      let writerFinished = false;
      let writerTimer: ReturnType<typeof setTimeout> | undefined;
      const held = f.store.db.storeScope(async () => {
        entered.open();
        await new Promise<void>((resolve) => {
          writerTimer = setTimeout(() => {
            writerFinished = true;
            resolve();
          }, 120);
        });
      });
      await entered.opened;

      const sessionSpy = vi.spyOn(f.store, "session");
      const abort = new AbortController();
      const abortTimer = setTimeout(() => abort.abort(), 10);
      try {
        await expect(
          invokeWired(f, path, {
            authorized: async () => true,
            signal: abort.signal,
          }),
        ).rejects.toThrow(/cancelled/i);
        expect(writerFinished).toBe(false);
        expect(sessionSpy).toHaveBeenCalledWith(f.sessionId, abort.signal);
      } finally {
        clearTimeout(abortTimer);
        await held;
        if (writerTimer) clearTimeout(writerTimer);
      }
    },
  );

  it("keeps TranscriptPages cache isolated across cancelled, revoked, and epoch-changed page reads", async () => {
    const f = await setupWiredSessionServices();
    const entered = gate();
    let writerFinished = false;
    const held = f.store.db.storeScope(async () => {
      entered.open();
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          writerFinished = true;
          resolve();
        }, 120);
      });
    });
    await entered.opened;

    // 1. A cancelled page read interrupts early and must not poison or populate TranscriptPages.
    const abortFirst = new AbortController();
    const abortTimer = setTimeout(() => abortFirst.abort(), 10);
    try {
      await expect(
        f.sessionService.page(
          { sessionId: f.sessionId, revision: f.revision, preview: true },
          { authorized: async () => true, signal: abortFirst.signal },
        ),
      ).rejects.toThrow(/cancelled/i);
      expect(writerFinished).toBe(false);
    } finally {
      clearTimeout(abortTimer);
      await held;
    }

    // 2. A healthy follow-up read still loads from store (proving cache was not populated by aborted read).
    const sessionSpy = vi.spyOn(f.store, "session");
    const okAbort = new AbortController();
    const loaded = await f.sessionService.page(
      { sessionId: f.sessionId, revision: f.revision, preview: true },
      { authorized: async () => true, signal: okAbort.signal },
    );
    expect(loaded.revision).toBe(f.revision);
    // HostStore.session(id, signal) recurses into this.session(id) inside cancellableSessionRead.
    const signalledCalls = sessionSpy.mock.calls.filter(([, signal]) => signal !== undefined);
    expect(signalledCalls).toEqual([[f.sessionId, okAbort.signal]]);

    // 3. Even after TranscriptPages caches the snapshot, a revoked or cancelled reader cannot read it.
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      f.sessionService.page(
        { sessionId: f.sessionId, revision: f.revision, preview: true },
        { authorized: async () => true, signal: preAborted.signal },
      ),
    ).rejects.toThrow("Request cancelled");

    await expect(
      f.sessionService.page(
        { sessionId: f.sessionId, revision: f.revision, preview: true },
        { authorized: async () => false, signal: new AbortController().signal },
      ),
    ).rejects.toThrow("Device authorization was revoked");

    // 4. Even on a TranscriptPages cache hit, a sourceEpoch change mid-call is still rejected.
    const pageSpy = vi.spyOn(f.transcriptPages, "page").mockImplementationOnce(async (...args) => {
      const result = await TranscriptPages.prototype.page.apply(f.transcriptPages, args);
      f.setEpoch("epoch-2");
      return result;
    });
    await expect(
      f.sessionService.page(
        { sessionId: f.sessionId, revision: f.revision, preview: true },
        { authorized: async () => true, signal: new AbortController().signal },
      ),
    ).rejects.toEqual(new SessionReadError("source-changed"));
    expect(pageSpy).toHaveBeenCalledOnce();
  });

  it("forwards the wired HTTP server request AbortSignal to HostStore.session across all five RPC paths", async () => {
    const f = await setupWiredHttpServer();
    // Keep auth check off the writer queue so the 120ms scope holds only the session read.
    vi.spyOn(f.store, "authenticated").mockResolvedValue(true);
    // Seed session_read_sources once so sessions.page reads its epoch on the read pool and
    // enters HostStore.session while the writer scope is held.
    const warm = await fetch(f.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${f.token}` },
      body: JSON.stringify({
        version: 1,
        environmentId: f.store.environmentId,
        method: "sessions.sync",
        params: { sessionId: f.sessionId },
      }),
    });
    await warm.text();

    const cases: Array<{ method: string; params: Record<string, unknown> }> = [
      {
        method: "sessions.page",
        params: { sessionId: f.sessionId, revision: f.revision, preview: true },
      },
      {
        method: "sessions.block",
        params: { sessionId: f.sessionId, blockId: "a1", revision: f.revision },
      },
      { method: "attachments.read", params: { sessionId: f.sessionId, id: "missing", offset: 0 } },
      { method: "sessions.inlineVisual", params: { sessionId: f.sessionId, id: f.visual.id } },
      { method: "sessions.workedTime", params: { sessionId: f.sessionId } },
    ];

    const originalSession = f.store.session.bind(f.store);

    for (const testCase of cases) {
      let outerCall = true;
      let receivedSignal: AbortSignal | undefined;
      let sessionRejectedBeforeWriter = false;
      let writerFinished = false;
      const entered = gate();
      const sessionStarted = gate();
      const sessionSettled = gate();

      const spy = vi.spyOn(f.store, "session").mockImplementation(async (id, signal) => {
        if (!outerCall) return await originalSession(id, signal);
        outerCall = false;
        receivedSignal = signal;
        sessionStarted.open();
        try {
          return await originalSession(id, signal);
        } catch (error) {
          if (!writerFinished) sessionRejectedBeforeWriter = true;
          throw error;
        } finally {
          sessionSettled.open();
        }
      });

      const held = f.store.db.storeScope(async () => {
        entered.open();
        await new Promise<void>((resolve) => {
          setTimeout(() => {
            writerFinished = true;
            resolve();
          }, 120);
        });
      });
      await entered.opened;

      const clientAbort = new AbortController();
      const request = fetch(f.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${f.token}` },
        body: JSON.stringify({
          version: 1,
          environmentId: f.store.environmentId,
          method: testCase.method,
          params: testCase.params,
        }),
        signal: clientAbort.signal,
      }).catch(() => undefined);

      await sessionStarted.opened;
      const abortTimer = setTimeout(() => clientAbort.abort(), 10);
      try {
        await request;
        await sessionSettled.opened;
        expect(receivedSignal, `${testCase.method} should pass AbortSignal`).toBeInstanceOf(
          AbortSignal,
        );
        expect(receivedSignal?.aborted, `${testCase.method} signal should abort`).toBe(true);
        expect(
          sessionRejectedBeforeWriter,
          `${testCase.method} should interrupt before 120ms writer completes`,
        ).toBe(true);
      } finally {
        clearTimeout(abortTimer);
        spy.mockRestore();
        await held;
      }
    }
  });
});
