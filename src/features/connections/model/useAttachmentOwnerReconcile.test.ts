// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttachmentOwnership, type AttachmentOwnershipRequest } from "./attachmentOwnership";
import { createMemoryDurableStore } from "./durableClientStore";
import { useAttachmentOwnerReconcile } from "./useAttachmentOwnerReconcile";

const draftListeners = vi.hoisted(
  () => new Set<(id: string, files: Array<{ id: string }>) => void>(),
);
const queueListeners = vi.hoisted(
  () =>
    new Set<
      (key: string, value: { messages: Array<{ attachments: Array<{ id: string }> }> }) => void
    >(),
);
const inventoryMock = vi.hoisted(() => ({
  read: vi.fn<() => Promise<Record<string, string[]>>>(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
  getAllWindows: async () => [{ label: "main" }],
}));
vi.mock("../../sessions/public/composerDraftStore", () => ({
  subscribePersistedComposerDrafts: (
    listener: (id: string, files: Array<{ id: string }>) => void,
  ) => {
    draftListeners.add(listener);
    return () => draftListeners.delete(listener);
  },
}));
vi.mock("./useRemoteQueue", () => ({
  subscribePersistedRemoteQueues: (
    listener: (
      key: string,
      value: { messages: Array<{ attachments: Array<{ id: string }> }> },
    ) => void,
  ) => {
    queueListeners.add(listener);
    return () => queueListeners.delete(listener);
  },
}));
vi.mock("./desktopAttachmentInventory", () => ({
  desktopAttachmentInventory: () => inventoryMock.read(),
}));

function Harness(props: Parameters<typeof useAttachmentOwnerReconcile>[0]) {
  useAttachmentOwnerReconcile(props);
  return null;
}

describe("useAttachmentOwnerReconcile", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let request: ReturnType<typeof vi.fn<AttachmentOwnershipRequest>>;
  let ownership: AttachmentOwnership;

  const baseProps = () => ({
    ownership,
    online: true,
    queueLoaded: true,
    machineId: "machine-1",
    environmentId: "env-1",
    shellId: "shell-1",
    projectKey: "project-1",
    sharedQueueEnabled: false,
    activeSessionId: "session-1",
    request,
  });

  const emitDraft = (shellId: string, ids: string[]) => {
    for (const listener of draftListeners)
      listener(
        shellId,
        ids.map((id) => ({ id })),
      );
  };

  const emitQueue = (sessionId: string, ids: string[]) => {
    for (const listener of queueListeners)
      listener(sessionId, {
        messages: [{ attachments: ids.map((id) => ({ id })) }],
      });
  };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    draftListeners.clear();
    queueListeners.clear();
    inventoryMock.read.mockReset();
    request = vi.fn(async () => ({ claims: [] }));
    ownership = new AttachmentOwnership(
      JSON.stringify(["desktop-composer", "shell-1", "main"]),
      JSON.stringify(["machine-1", "env-1"]),
      request,
      createMemoryDurableStore(),
    );
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.unstubAllGlobals();
  });

  it("coalesces 10 synchronous draft changes into one inventory sweep", async () => {
    let latestIds: string[] = [];
    inventoryMock.read.mockImplementation(async () => ({ draft: [...latestIds], pending: [] }));

    await act(async () => {
      root.render(h(Harness, baseProps()));
    });
    await vi.waitFor(() => expect(inventoryMock.read).toHaveBeenCalledTimes(1));

    inventoryMock.read.mockClear();
    const reconcileSpy = vi.spyOn(ownership, "reconcileDurable");
    for (let i = 1; i <= 10; i++) {
      latestIds = Array.from({ length: i }, (_, idx) => `file-${idx}`);
      emitDraft("shell-1", latestIds);
    }

    await vi.waitFor(() => expect(reconcileSpy).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(inventoryMock.read).toHaveBeenCalledTimes(1);
    expect(reconcileSpy).toHaveBeenCalledTimes(1);
    expect(reconcileSpy).toHaveBeenLastCalledWith({ draft: latestIds, pending: [] });
  });

  it("coalesces 10 synchronous changes arriving during an in-flight sweep into one follow-up sweep", async () => {
    const firstGate = Promise.withResolvers<Record<string, string[]>>();
    let latestIds: string[] = [];
    let calls = 0;
    inventoryMock.read.mockImplementation(() => {
      calls++;
      if (calls === 1) return firstGate.promise;
      return Promise.resolve({ draft: [...latestIds], pending: [] });
    });

    await act(async () => {
      root.render(h(Harness, baseProps()));
    });
    await vi.waitFor(() => expect(inventoryMock.read).toHaveBeenCalledTimes(1));

    // Fire 10 synchronous draft and queue changes while the first sweep is still in flight.
    for (let i = 1; i <= 5; i++) {
      latestIds = Array.from({ length: i }, (_, idx) => `draft-${idx}`);
      emitDraft("shell-1", latestIds);
      emitQueue("session-1", [`queue-${i}`]);
    }
    // Unrelated shells and sessions must be ignored.
    emitDraft("other-shell", ["ignored"]);
    emitQueue("other-session", ["ignored"]);

    firstGate.resolve({ draft: [], pending: [] });

    await vi.waitFor(() => expect(inventoryMock.read).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(inventoryMock.read).toHaveBeenCalledTimes(2);
    expect(await ownership.sourceIds((source) => source === "draft")).toEqual(new Set(latestIds));
  });

  it("warns and retries on the next notification even when attachment IDs are unchanged after a failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      inventoryMock.read
        .mockResolvedValueOnce({ draft: [], pending: [] })
        .mockRejectedValueOnce(new Error("inventory failed"))
        .mockResolvedValueOnce({ draft: ["file-a"], pending: [] });

      await act(async () => {
        root.render(h(Harness, baseProps()));
      });
      await vi.waitFor(() => expect(inventoryMock.read).toHaveBeenCalledTimes(1));

      emitDraft("shell-1", ["file-a"]);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));

      // Same attachment IDs after failure must still trigger a retry.
      emitDraft("shell-1", ["file-a"]);
      await vi.waitFor(() => expect(inventoryMock.read).toHaveBeenCalledTimes(3));
      expect(await ownership.sourceIds((source) => source === "draft")).toEqual(
        new Set(["file-a"]),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("stops an in-flight sweep from reconciling after unmount", async () => {
    const gate = Promise.withResolvers<Record<string, string[]>>();
    inventoryMock.read.mockImplementationOnce(() => gate.promise);
    const reconcileSpy = vi.spyOn(ownership, "reconcileDurable");

    await act(async () => {
      root.render(h(Harness, baseProps()));
    });
    await vi.waitFor(() => expect(inventoryMock.read).toHaveBeenCalledTimes(1));

    await act(async () => {
      root.unmount();
    });
    gate.resolve({ draft: ["late"], pending: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reconcileSpy).not.toHaveBeenCalled();
  });
});
