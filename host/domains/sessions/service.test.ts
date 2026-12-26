import { describe, expect, it, vi } from "vitest";
import { SessionReadError } from "./read-errors";
import {
  createSessionReadService,
  type ReadSync,
  type SessionReadPorts,
  type SessionDomainContext,
} from "./service";

type Block = {
  id: string;
  role: string;
  text: string;
  approval?: { decided?: boolean };
  draft?: boolean;
  durationMs?: number;
};
type View = {
  revision: number;
  status: "idle" | "running" | "interrupted";
  session: { title: string; blocks: Block[]; extension: string };
  secretExtension: string;
};
type Delta = {
  revision: number;
  status: "idle" | "running" | "interrupted";
  session: { title: string };
  head?: { count: number; chain: string };
};
type Sync = ReadSync<View, Delta, Block>;
const context = (): SessionDomainContext => ({ authorized: vi.fn(async () => true) });
function setup() {
  const value: View = {
    revision: 8,
    status: "running",
    session: {
      title: "full",
      blocks: [
        { id: "u", role: "user", text: "user" },
        { id: "a", role: "assistant", text: "answer" },
        { id: "s", role: "system", text: "system" },
        { id: "p", role: "assistant", text: "", approval: {} },
      ],
      extension: "keep",
    },
    secretExtension: "keep",
  };
  const sync: Sync = { kind: "snapshot", value };
  const ports: SessionReadPorts<View, Delta, { id: string }, Sync> = {
    repository: {
      projectList: vi.fn(async () => ({ list: [{ id: "session" }], etag: "etag" })),
      session: vi.fn(async () => value),
      revision: vi.fn(async () => value.revision),
      sessionSync: vi.fn(async () => ({ current: value, sync })),
      readView: vi.fn(async () => value),
    },
    transcript: {
      page: vi.fn(async (load) => ({ value: await load(), revision: 8, totalBlocks: 4 })),
      preview: vi.fn((view) => view),
      summaryPage: vi.fn((view) => ({ value: view, revision: 8, totalBlocks: 4 })),
      partial: vi.fn(() => undefined),
      withHead: vi.fn(() => ({ head: { count: 4, chain: "hash" } })),
      previewRewindHistory: vi.fn(() => ({})),
    },
    visuals: {
      contains: vi.fn(() => false),
      read: vi.fn(async () => ({ title: "Chart", html: "<p>Chart</p>", height: 240 })),
    },
    transfers: { respond: vi.fn((_id, value) => value), chunk: vi.fn(() => ({ data: "piece" })) },
    revisionWaits: { wait: vi.fn(async () => {}) },
  };
  return { value, ports, service: createSessionReadService(ports), auth: context() };
}

describe("session read domain", () => {
  it("long-polls revision metadata and loads the transcript only at settlement", async () => {
    const { service, ports, value, auth } = setup();
    vi.mocked(ports.revisionWaits.wait).mockImplementation(async (read) => {
      expect(await read()).toBe(8);
      value.revision = 9;
      expect(await read()).toBe(9);
    });
    await service.sync({ sessionId: "session", revision: 8, waitMs: 500 }, auth);
    expect(ports.repository.revision).toHaveBeenCalledTimes(2);
    expect(ports.repository.session).not.toHaveBeenCalled();
    expect(ports.repository.sessionSync).toHaveBeenCalledOnce();
  });

  it("answers an unchanged revision from metadata without loading the transcript", async () => {
    const { ports, auth, value } = setup();
    const sourceEpoch = vi.fn(async () => "epoch");
    const service = createSessionReadService({ ...ports, sourceEpoch });
    const known = { sessionId: "s", revision: 8, sourceEpoch: "epoch" };
    const unchanged = { kind: "unchanged", revision: 8, sourceEpoch: "epoch" };
    expect(await service.sync(known, auth)).toEqual(unchanged);
    expect(await service.stream(known, auth)).toEqual(unchanged);
    expect(ports.repository.sessionSync).not.toHaveBeenCalled();
    expect(ports.repository.session).not.toHaveBeenCalled();

    // A moved revision, an unknown source or an owner change during the read is not "unchanged".
    value.revision = 9;
    await service.sync(known, auth);
    expect(ports.repository.sessionSync).toHaveBeenCalledOnce();
    value.revision = 8;
    await service.sync({ ...known, sourceEpoch: "older" }, auth);
    expect(ports.repository.sessionSync).toHaveBeenCalledTimes(2);
    sourceEpoch.mockResolvedValueOnce("epoch").mockResolvedValueOnce("next");
    await expect(service.sync(known, auth)).rejects.toThrow(SessionReadError);
  });

  it("reads a stored visual only from its conversation and rechecks authorization before disclosure", async () => {
    const { service, ports, auth, value } = setup();
    const id = "a".repeat(64);
    await expect(service.inlineVisual({ sessionId: "other", id }, auth)).rejects.toThrow(
      "Visual is unavailable in this conversation",
    );
    expect(ports.visuals.read).not.toHaveBeenCalled();

    vi.mocked(ports.visuals.contains).mockReturnValue(true);
    await expect(service.inlineVisual({ sessionId: "owner", id }, auth)).resolves.toMatchObject({
      html: "<p>Chart</p>",
    });
    expect(ports.visuals.contains).toHaveBeenCalledWith(value.session.blocks, id);
    expect(ports.visuals.read).toHaveBeenCalledWith(id);
    vi.mocked(auth.authorized).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(service.inlineVisual({ sessionId: "owner", id }, auth)).rejects.toThrow(
      "Device authorization was revoked",
    );
  });
  it("resolves an attachment download from the store and discloses nothing after revocation", async () => {
    const { service, ports, auth, value } = setup();
    vi.mocked(ports.repository.session).mockResolvedValue(value);
    await expect(service.attachmentView("host-session", auth)).resolves.toBe(value);
    vi.mocked(auth.authorized).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(service.attachmentView("host-session", auth)).rejects.toThrow(
      "Device authorization was revoked",
    );
  });
  it("checks an explicit reference before reading and again before disclosure", async () => {
    const { service, ports, auth } = setup();
    ports.assertReference = vi.fn(async () => {});
    const reference = { kind: "host", environmentId: "host", sessionId: "s" };
    await service.get({ sessionId: "s", reference }, auth);
    expect(ports.assertReference).toHaveBeenCalledTimes(2);
    expect(ports.assertReference).toHaveBeenCalledWith("s", reference);
  });
  it("never reads a transcript for a mismatched origin", async () => {
    const { service, ports, auth } = setup();
    ports.assertReference = vi.fn(async () => {
      throw new Error("Reference unavailable");
    });
    await expect(service.get({ sessionId: "s", reference: {} }, auth)).rejects.toThrow(
      "Reference unavailable",
    );
    expect(ports.repository.readView).not.toHaveBeenCalled();
  });
  it("does not disclose a reference whose origin changes during the read", async () => {
    const { service, ports, auth } = setup();
    ports.assertReference = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Reference unavailable"));
    await expect(service.get({ sessionId: "s", reference: {} }, auth)).rejects.toThrow(
      "Reference unavailable",
    );
    expect(ports.repository.readView).toHaveBeenCalledOnce();
  });
  it("rejects reference reads when their verifier is unavailable", async () => {
    const { service, ports, auth } = setup();
    await expect(service.get({ sessionId: "s", reference: {} }, auth)).rejects.toThrow(
      "Reference unavailable",
    );
    expect(ports.repository.readView).not.toHaveBeenCalled();
  });
  it.each(["sync", "page", "stream"] as const)(
    "rejects a changed source epoch during %s as a typed retry",
    async (method) => {
      const { service, ports, auth } = setup();
      ports.sourceEpoch = vi
        .fn()
        .mockResolvedValueOnce("original")
        .mockResolvedValue("replacement");
      await expect(service[method]({ sessionId: "session" }, auth)).rejects.toEqual(
        new SessionReadError("source-changed"),
      );
    },
  );
  it("keeps legacy list/etag negotiation and complete metadata", async () => {
    const { service, ports, auth } = setup();
    expect(await service.list({ projectId: "p" }, auth)).toEqual([{ id: "session" }]);
    await service.list({ projectId: "p", parentSessionId: "parent" }, auth);
    expect(ports.repository.projectList).toHaveBeenLastCalledWith("p", "parent");
    expect(await service.list({ projectId: "p", known: "etag" }, auth)).toEqual({
      unchanged: true,
      etag: "etag",
    });
    expect(await service.list({ projectId: "p", known: "old" }, auth)).toEqual({
      etag: "etag",
      sessions: [{ id: "session" }],
    });
  });
  it("does not expose a read completed after authorization was revoked", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.repository.projectList).mockImplementation(async () => {
      auth.authorized = async () => false;
      return { list: [{ id: "secret" }], etag: "e" };
    });
    await expect(service.list({ projectId: "p" }, auth)).rejects.toThrow("revoked");
  });
  it("never loads data for an already cancelled request", async () => {
    const { service, ports, auth } = setup();
    const abort = new AbortController();
    abort.abort();
    await expect(
      service.get({ sessionId: "s" }, { ...auth, signal: abort.signal }),
    ).rejects.toThrow("cancelled");
    expect(ports.repository.readView).not.toHaveBeenCalled();
  });
  it("pages the stored session and preserves extension fields", async () => {
    const { service, ports, auth } = setup();
    const result = await service.page(
      { sessionId: "s", before: 2, revision: 8, preview: true, digests: true },
      auth,
    );
    expect(ports.transcript.page).toHaveBeenCalledWith(expect.any(Function), "s", 2, 8, true, true);
    expect(result).toMatchObject({ revision: 8, totalBlocks: 4 });
    expect(ports.repository.session).toHaveBeenCalledWith("s");
  });
  it("checks authorization again when a revision wait ends", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.revisionWaits.wait).mockImplementation(async (_read, _rev, _ms, cancelled) => {
      auth.authorized = async () => false;
      expect(await cancelled()).toBe(true);
    });
    await expect(service.sync({ sessionId: "s", revision: 8, waitMs: 500 }, auth)).rejects.toThrow(
      "revoked",
    );
  });
  it("propagates request cancellation to the revision waiter", async () => {
    const { service, ports, auth } = setup();
    const abort = new AbortController();
    vi.mocked(ports.revisionWaits.wait).mockImplementation(async (_read, _rev, _ms, cancelled) => {
      abort.abort();
      expect(await cancelled()).toBe(true);
    });
    await expect(
      service.sync({ sessionId: "s", revision: 8, waitMs: 500 }, { ...auth, signal: abort.signal }),
    ).rejects.toThrow("cancelled");
  });
  it("loads the stored view and its sync through one cancellable read", async () => {
    const { service, ports, auth } = setup();
    const abort = new AbortController();
    await service.sync({ sessionId: "s", revision: 7 }, { ...auth, signal: abort.signal });
    expect(ports.repository.sessionSync).toHaveBeenCalledOnce();
    expect(ports.repository.sessionSync).toHaveBeenCalledWith("s", 7, abort.signal);
  });
  it("falls back to a bounded snapshot when partial sync cannot be formed", async () => {
    const { service, ports, auth } = setup();
    await service.sync(
      { sessionId: "s", revision: 7, partial: true, loadedBlockIds: ["u"], digests: true },
      auth,
    );
    expect(ports.transcript.partial).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(Object),
      ["u"],
      true,
    );
    expect(ports.transcript.page).toHaveBeenCalledWith(
      expect.any(Function),
      "s",
      undefined,
      undefined,
      true,
      true,
    );
    expect(ports.transcript.preview).toHaveBeenCalledWith(expect.any(Object), true);
  });
  it("returns a bounded tail page for partial sync after sourceEpoch rotates on restart", async () => {
    const { ports, auth, value } = setup();
    const paged = {
      ...value,
      history: { before: 2, revision: 8, totalBlocks: 4 },
      session: { ...value.session, blocks: value.session.blocks.slice(2) },
    };
    vi.mocked(ports.transcript.page).mockResolvedValueOnce({
      value: paged,
      before: 2,
      revision: 8,
      totalBlocks: 4,
    });
    const service = createSessionReadService({
      ...ports,
      sourceEpoch: async () => "epoch-after-restart",
    });
    const result = await service.sync(
      {
        sessionId: "s",
        revision: 8,
        sourceEpoch: "epoch-before-restart",
        partial: true,
        loadedBlockIds: ["u"],
        digests: true,
      },
      auth,
    );
    expect(ports.transcript.partial).not.toHaveBeenCalled();
    expect(ports.transcript.page).toHaveBeenCalledWith(
      expect.any(Function),
      "s",
      undefined,
      undefined,
      true,
      true,
    );
    expect(result).toMatchObject({
      kind: "snapshot",
      value: {
        sourceEpoch: "epoch-after-restart",
        history: { before: 2, revision: 8, totalBlocks: 4 },
      },
    });
  });
  it.each([
    { label: "empty ID", ids: [""] },
    { label: "oversize ID", ids: ["x".repeat(513)] },
    { label: "non-string ID", ids: [42] },
    { label: "too many IDs", ids: Array(32769).fill("x") },
  ])("rejects invalid loaded IDs: $label", async ({ ids }) => {
    const { service, auth } = setup();
    await expect(
      service.sync({ sessionId: "s", partial: true, loadedBlockIds: ids }, auth),
    ).rejects.toThrow("Invalid loaded block IDs");
  });
  it("adds the full transcript head and rewind preview to a delta", async () => {
    const { service, ports, auth } = setup();
    const current = await ports.repository.session("s");
    vi.mocked(ports.repository.sessionSync).mockResolvedValue({
      current,
      sync: {
        kind: "delta",
        base: 7,
        value: { revision: 8, status: "running", session: { title: "new" } },
        blockIds: [],
        blocks: [],
      },
    });
    expect(await service.sync({ sessionId: "s", revision: 7, digests: true }, auth)).toMatchObject({
      kind: "delta",
      value: { head: { count: 4, chain: "hash" } },
    });
    expect(ports.transcript.previewRewindHistory).toHaveBeenCalledWith({ title: "new" });
  });
  it("keeps legacy get revision and assistant/system/approval summary behavior", async () => {
    const { service, ports, auth } = setup();
    expect(await service.get({ sessionId: "s", revision: 8 }, auth)).toBeNull();
    const result = await service.get({ sessionId: "s", preview: true, summary: true }, auth);
    expect(result?.session.blocks.map((block) => block.id)).toEqual(["a", "s", "p"]);
    expect(ports.transcript.summaryPage).toHaveBeenCalledOnce();
  });
  it("pins full block reads to their revision and retains history size", async () => {
    const { service, auth } = setup();
    await expect(
      service.block({ sessionId: "s", blockId: "a", revision: 7 }, auth),
    ).rejects.toThrow("Transcript changed");
    await expect(
      service.block({ sessionId: "s", blockId: "missing", revision: 8 }, auth),
    ).rejects.toThrow("no longer exists");
    expect(await service.block({ sessionId: "s", blockId: "a", revision: 8 }, auth)).toMatchObject({
      kind: "snapshot",
      value: { session: { blocks: [{ id: "a" }] }, history: { revision: 8, totalBlocks: 4 } },
    });
  });
  it("uses a transfer's pinned slice and propagates repository failures", async () => {
    const { service, ports, auth } = setup();
    expect(await service.syncChunk({ sessionId: "s", transfer: "t", offset: 4 }, auth)).toEqual({
      data: "piece",
    });
    expect(ports.transfers.chunk).toHaveBeenCalledWith("s", "t", 4);
    vi.mocked(ports.repository.readView).mockRejectedValue(new Error("unavailable"));
    await expect(service.get({ sessionId: "s" }, auth)).rejects.toThrow("unavailable");
  });
});

it("opens a tail stream with the newest page only when the transcript does not fit one", async () => {
  const f = setup();
  const tail = {
    ...f.value,
    session: { ...f.value.session, blocks: f.value.session.blocks.slice(2) },
  };
  const pageValue = { ...tail, history: { before: 2, revision: 8, totalBlocks: 4 } };
  vi.mocked(f.ports.transcript.page).mockResolvedValueOnce({
    value: pageValue as unknown as View,
    before: 2,
    revision: 8,
    totalBlocks: 4,
  });
  const paged = await f.service.stream({ sessionId: "session", tail: true }, f.auth);
  expect(paged).toMatchObject({ kind: "snapshot", value: { history: { before: 2 } } });
  // Everything fits one page: the full snapshot is kept.
  vi.mocked(f.ports.transcript.page).mockResolvedValueOnce({
    value: f.value,
    revision: 8,
    totalBlocks: 4,
  });
  const full = await f.service.stream({ sessionId: "session", tail: true }, f.auth);
  expect(full).toMatchObject({
    kind: "snapshot",
    value: { session: { blocks: f.value.session.blocks } },
  });
  // A client that did not ask for a tail still gets the whole transcript.
  vi.mocked(f.ports.transcript.page).mockClear();
  const legacy = await f.service.stream({ sessionId: "session" }, f.auth);
  expect(legacy).toMatchObject({
    kind: "snapshot",
    value: { session: { blocks: f.value.session.blocks } },
  });
  expect(f.ports.transcript.page).not.toHaveBeenCalled();
});

it("sums finished submitted turns for the worked-time read", async () => {
  const f = setup();
  f.value.session.blocks = [
    { id: "u1", role: "user", text: "", durationMs: 60_000 },
    { id: "u2", role: "user", text: "", durationMs: 30_000.4 },
    { id: "d", role: "user", text: "", durationMs: 9_000, draft: true },
    { id: "a", role: "assistant", text: "", durationMs: 5_000 },
    { id: "neg", role: "user", text: "", durationMs: -1 },
    { id: "run", role: "user", text: "" },
  ];
  await expect(f.service.workedTime({ sessionId: "session" }, f.auth)).resolves.toEqual({
    workedMs: 90_000,
  });
  expect(f.auth.authorized).toHaveBeenCalled();
});

describe("session read cancellation", () => {
  type FivePath = "page" | "block" | "attachmentView" | "inlineVisual" | "workedTime";
  const visualId = "a".repeat(64);

  function invokePath(
    service: ReturnType<typeof setup>["service"],
    path: FivePath,
    auth: SessionDomainContext,
  ) {
    switch (path) {
      case "page":
        return service.page(
          { sessionId: "s", before: 2, revision: 8, preview: true, digests: true },
          auth,
        );
      case "block":
        return service.block({ sessionId: "s", blockId: "a", revision: 8 }, auth);
      case "attachmentView":
        return service.attachmentView("s", auth);
      case "inlineVisual":
        return service.inlineVisual({ sessionId: "s", id: visualId }, auth);
      case "workedTime":
        return service.workedTime({ sessionId: "s" }, auth);
    }
  }

  it.each(["page", "block", "attachmentView", "inlineVisual", "workedTime"] as const)(
    "interrupts a 120ms %s read when aborted after 10ms instead of running to completion",
    async (path) => {
      const { service, ports, auth, value } = setup();
      vi.mocked(ports.visuals.contains).mockReturnValue(true);
      let completed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let receivedSignal: AbortSignal | undefined;

      vi.mocked(ports.repository.session).mockImplementation(
        (_id, signal) =>
          new Promise<View>((resolve, reject) => {
            receivedSignal = signal;
            const onAbort = () => {
              if (timer) clearTimeout(timer);
              reject(new Error("Session read cancelled before completion."));
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener("abort", onAbort, { once: true });
            timer = setTimeout(() => {
              signal?.removeEventListener("abort", onAbort);
              completed = true;
              resolve(value);
            }, 120);
          }),
      );

      const abort = new AbortController();
      const abortTimer = setTimeout(() => abort.abort(), 10);
      try {
        await expect(invokePath(service, path, { ...auth, signal: abort.signal })).rejects.toThrow(
          /cancelled/i,
        );
      } finally {
        clearTimeout(abortTimer);
        if (timer) clearTimeout(timer);
      }

      expect(receivedSignal).toBe(abort.signal);
      expect(ports.repository.session).toHaveBeenCalledWith("s", abort.signal);
      expect(completed).toBe(false);
      expect(ports.visuals.read).not.toHaveBeenCalled();
      expect(ports.transfers.respond).not.toHaveBeenCalled();
    },
  );

  it("stops page before reading transcript or cache when aborted during sourceEpoch", async () => {
    const { service, ports, auth } = setup();
    const abort = new AbortController();
    ports.sourceEpoch = vi.fn(async () => {
      abort.abort();
      return "epoch-1";
    });

    await expect(
      service.page({ sessionId: "s", revision: 8 }, { ...auth, signal: abort.signal }),
    ).rejects.toThrow("Request cancelled");
    expect(ports.transcript.page).not.toHaveBeenCalled();
    expect(ports.repository.session).not.toHaveBeenCalled();
    expect(ports.transfers.respond).not.toHaveBeenCalled();
  });

  it("stops inlineVisual before reading visual storage if aborted as session read settles", async () => {
    const { service, ports, auth, value } = setup();
    const abort = new AbortController();
    vi.mocked(ports.visuals.contains).mockReturnValue(true);
    vi.mocked(ports.repository.session).mockImplementation(async (_id, signal) => {
      expect(signal).toBe(abort.signal);
      abort.abort();
      return value;
    });

    await expect(
      service.inlineVisual({ sessionId: "s", id: visualId }, { ...auth, signal: abort.signal }),
    ).rejects.toThrow("Request cancelled");
    expect(ports.visuals.read).not.toHaveBeenCalled();
  });

  it.each(["page", "block", "attachmentView", "inlineVisual", "workedTime"] as const)(
    "preserves revocation checks on %s when a live signal is present",
    async (path) => {
      const { service, ports, auth } = setup();
      vi.mocked(ports.visuals.contains).mockReturnValue(true);
      vi.mocked(auth.authorized).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const abort = new AbortController();

      await expect(invokePath(service, path, { ...auth, signal: abort.signal })).rejects.toThrow(
        "Device authorization was revoked",
      );
      expect(ports.repository.session).toHaveBeenCalledWith("s", abort.signal);
    },
  );

  it("preserves sourceEpoch mismatch detection on page when a live signal is present", async () => {
    const { service, ports, auth } = setup();
    const abort = new AbortController();
    ports.sourceEpoch = vi.fn().mockResolvedValueOnce("epoch-1").mockResolvedValueOnce("epoch-2");

    await expect(
      service.page({ sessionId: "s", revision: 8 }, { ...auth, signal: abort.signal }),
    ).rejects.toEqual(new SessionReadError("source-changed"));
    expect(ports.repository.session).toHaveBeenCalledWith("s", abort.signal);
  });
});
