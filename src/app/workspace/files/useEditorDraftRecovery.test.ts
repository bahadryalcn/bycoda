// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useEditorDraftRecovery,
  editorDraftRecoveryKey,
  STARTUP_RETRY_DELAYS_MS,
} from "./useEditorDraftRecovery";
import {
  createEditorDraftRecovery,
  EditorDraftRecoveryError,
  type EditorDraftRecoveryMetadata,
} from "../../../features/files/data/editorDraftRecovery";

const bridge = vi.hoisted(() => ({
  list: vi.fn(),
  prepare: vi.fn(),
  hide: vi.fn(),
  remove: vi.fn(),
  release: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../../features/files/data/editorDraftRecovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/files/data/editorDraftRecovery")>()),
  listEditorDraftRecovery: bridge.list,
  hideEditorDraftRecovery: bridge.hide,
  removeEditorDraftRecovery: bridge.remove,
  prepareEditorDraftRestore: bridge.prepare,
  releaseEditorDraftRestore: bridge.release,
}));
const row = (id = "source") =>
  ({
    ownerId: "a".repeat(64),
    documentId: id,
    revision: 1,
    payloadDigest: "b".repeat(64),
    path: "/repo/a.txt",
    state: "retained",
    serializedTextDigest: "c".repeat(64),
    baselineDigest: "d".repeat(64),
  }) as EditorDraftRecoveryMetadata;
const page = (records = [row()], next: { ownerId: string; documentId: string } | null = null) => ({
  version: 1,
  qualified: false,
  records,
  next,
});
const prepared = (documentId: string) => ({
  version: 1,
  qualified: false,
  source: row(),
  target: {
    ownerEpoch: "a".repeat(64),
    documentId,
    path: "/repo/a.txt",
    revision: 1,
    payloadDigest: "b".repeat(64),
  },
  payload: { text: "draft", diskBaseline: "base", eol: "lf" },
});
let root: Root;
let host: HTMLDivElement;
let result: ReturnType<typeof useEditorDraftRecovery>;
let allowed: boolean;
let openTargets: Set<string>;
let onOpen: ReturnType<typeof vi.fn>;
function Harness() {
  result = useEditorDraftRecovery({
    allowPath: () => allowed,
    isTargetOpen: (id) => openTargets.has(id),
    onOpen,
  });
  return null;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  allowed = true;
  openTargets = new Set();
  bridge.list.mockReset().mockResolvedValue(page());
  bridge.hide.mockReset().mockResolvedValue(undefined);
  bridge.remove.mockReset().mockResolvedValue(undefined);
  bridge.prepare
    .mockReset()
    .mockImplementation(async (_source, { documentId }) => prepared(documentId));
  onOpen = vi.fn(async (value) => {
    openTargets.add(value.target.documentId);
  });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const mount = () =>
  act(async () => root.render(createElement(StrictMode, null, createElement(Harness))));

it("retains a single pending initial catalog through StrictMode and publishes metadata after its actual read", async () => {
  let finish!: (value: ReturnType<typeof page>) => void;
  bridge.list.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await mount();
  expect(bridge.list).toHaveBeenCalledTimes(1);
  await act(async () => finish(page()));
  expect(result.records).toEqual([row()]);
  expect(result.loading).toBe(false);
});
it("backs off transient startup failures, bounds retries, pauses in background, and skips permanent errors", async () => {
  vi.useFakeTimers();
  const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  let visibility: DocumentVisibilityState = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  try {
    bridge.list.mockReset().mockRejectedValue(new Error("Host is starting"));
    await mount();
    expect(result.error).toBe("transient");
    expect(bridge.list).toHaveBeenCalledTimes(1);

    // First backoff retry at 5s.
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(bridge.list).toHaveBeenCalledTimes(2);

    // Second backoff waits 10s, not 5s.
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(bridge.list).toHaveBeenCalledTimes(2);

    // Pausing in the background suspends pending startup retries.
    visibility = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(bridge.list).toHaveBeenCalledTimes(2);

    // Returning to visible resumes bounded backoff until exhausted.
    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    for (const delay of STARTUP_RETRY_DELAYS_MS.slice(1)) {
      await act(async () => vi.advanceTimersByTimeAsync(delay));
    }
    const callsAtCap = bridge.list.mock.calls.length;
    expect(callsAtCap).toBe(1 + STARTUP_RETRY_DELAYS_MS.length);
    await act(async () => vi.advanceTimersByTimeAsync(300_000));
    expect(bridge.list).toHaveBeenCalledTimes(callsAtCap);

    // Manual refresh remains accessible after auto-retries stop.
    bridge.list.mockResolvedValueOnce(page());
    await act(async () => result.refresh());
    expect(result.records).toEqual([row()]);
    expect(result.error).toBeNull();
  } finally {
    if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
    else delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
    vi.useRealTimers();
  }
});

it("does not auto-retry permanent invalid-response or unsupported inventory errors", async () => {
  vi.useFakeTimers();
  try {
    bridge.list.mockReset().mockRejectedValue(new EditorDraftRecoveryError("invalid-response"));
    await mount();
    expect(result.error).toBe("invalid-response");
    expect(bridge.list).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(bridge.list).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the previous catalog when a later pagination refresh fails", async () => {
  await mount();
  bridge.list
    .mockResolvedValueOnce(page([row("new")], { ownerId: "a".repeat(64), documentId: "new" }))
    .mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => result.refresh());
  expect(result.records).toEqual([row()]);
  expect(result.error).toBe("transient");
});
it("refuses duplicate inventory identities instead of fabricating a complete list", async () => {
  bridge.list.mockResolvedValue(page([row(), row()]));
  await mount();
  expect(result.error).toBe("inventory-changed");
  expect(result.records).toHaveLength(0);
});

it("only hides an allowed copy after Native acknowledges the exact revision", async () => {
  await mount();
  allowed = false;
  await expect(result.hide(row())).rejects.toThrow("Recovery copy unavailable");
  expect(bridge.hide).not.toHaveBeenCalled();

  allowed = true;
  bridge.hide.mockRejectedValueOnce(new Error("revision conflict"));
  await act(async () => {
    await expect(result.hide(row())).rejects.toThrow("revision conflict");
  });
  expect(result.records).toEqual([row()]);

  await act(async () => result.hide(row()));
  const { ownerId, documentId, revision, payloadDigest } = row();
  expect(bridge.hide).toHaveBeenLastCalledWith({ ownerId, documentId, revision, payloadDigest });
  expect(result.records).toEqual([]);
  expect(result.hiddenRecords).toEqual([row()]);
  expect(result.pendingKeys.size).toBe(0);
});
it("uses the same target ID for unknown-ACK retry and deduplicates a pending click", async () => {
  await mount();
  bridge.prepare.mockRejectedValueOnce(new Error("unknown ack"));
  await act(async () => {
    await expect(result.restore(row())).rejects.toThrow("unknown ack");
  });
  const id = bridge.prepare.mock.calls[0][1].documentId;
  let finish!: (value: ReturnType<typeof prepared>) => void;
  bridge.prepare.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  let pending!: Promise<void>;
  act(() => {
    pending = result.restore(row());
    expect(result.restore(row())).toBe(pending);
  });
  expect(bridge.prepare).toHaveBeenCalledTimes(1);
  await act(async () => {
    await Promise.resolve();
    finish(prepared(id));
    await pending;
  });
  expect(bridge.prepare.mock.calls[1][1].documentId).toBe(id);
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(result.errors.has(editorDraftRecoveryKey(row()))).toBe(false);
});
it("retains accepted copy identity across open failure but creates a fresh copy after an opened tab was closed", async () => {
  await mount();
  onOpen.mockRejectedValueOnce(new Error("open failed"));
  await act(async () => {
    await expect(result.restore(row())).rejects.toThrow("open failed");
  });
  await act(async () => result.restore(row()));
  const id = bridge.prepare.mock.calls[0][1].documentId;
  expect(bridge.prepare.mock.calls[1][1].documentId).toBe(id);
  expect(bridge.release).not.toHaveBeenCalled();
  openTargets.clear();
  await act(async () => result.restore(row()));
  expect(bridge.prepare.mock.calls[2][1].documentId).not.toBe(id);
  // The closed tab's preparation is released, so it cannot crowd out an open one.
  expect(bridge.release).toHaveBeenCalledWith(id);
});
it("rechecks current concealment after preparation before opening and preserves the source catalog", async () => {
  await mount();
  let finish!: (value: ReturnType<typeof prepared>) => void;
  bridge.prepare.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  let pending!: Promise<void>;
  act(() => {
    pending = result.restore(row());
  });
  await act(async () => {
    await Promise.resolve();
  });
  allowed = false;
  await act(async () => {
    finish(prepared("copy"));
    await expect(pending).rejects.toThrow("unavailable");
  });
  expect(onOpen).not.toHaveBeenCalled();
  expect(result.records).toEqual([row()]);
  expect(result.errorReasons.has(editorDraftRecoveryKey(row()))).toBe(false);
});

it("records safe typed reasons for capacity and preparation failures and clears them on retry or removal", async () => {
  const rows = Array.from({ length: 65 }, (_, index) => row(`doc-${index}`));
  bridge.list.mockResolvedValueOnce(page(rows));
  await mount();
  // Open 64 targets to hit preflight capacity on the 65th row.
  for (let i = 0; i < 64; i++) {
    await act(async () => result.restore(rows[i]!));
  }
  const overflowKey = editorDraftRecoveryKey(rows[64]!);
  await act(async () => {
    await expect(result.restore(rows[64]!)).rejects.toThrow("Recovery capacity reached");
  });
  expect(result.errorReasons.get(overflowKey)).toBe("capacity");

  // Closing one open target lets the retry succeed and clears the stored reason.
  openTargets.delete([...openTargets][0]!);
  bridge.prepare.mockRejectedValueOnce(new EditorDraftRecoveryError("deadline"));
  await act(async () => {
    await expect(result.restore(rows[64]!)).rejects.toThrow("deadline");
  });
  expect(result.errorReasons.get(overflowKey)).toBe("deadline");

  await act(async () => result.restore(rows[64]!));
  expect(result.errorReasons.has(overflowKey)).toBe(false);
});

it("loads hidden copies on demand, respects project concealment and removes only after exact Native acknowledgement", async () => {
  await mount();
  expect(bridge.list).toHaveBeenCalledTimes(1);
  expect(result.hiddenRecords).toEqual([]);

  const hiddenRow = row("hidden-source");
  bridge.list.mockResolvedValueOnce(page([hiddenRow]));
  await act(async () => result.refreshHidden());
  expect(bridge.list).toHaveBeenLastCalledWith({ after: null, limit: 100, hidden: true });
  expect(result.hiddenRecords).toEqual([hiddenRow]);
  expect(result.records).toEqual([row()]);

  // Concealed paths stay hidden from hiddenRecords and cannot be removed.
  allowed = false;
  await act(async () => root.render(createElement(StrictMode, null, createElement(Harness))));
  expect(result.hiddenRecords).toEqual([]);
  await expect(result.remove(hiddenRow)).rejects.toThrow("Recovery copy unavailable");
  expect(bridge.remove).not.toHaveBeenCalled();

  allowed = true;
  await act(async () => root.render(createElement(StrictMode, null, createElement(Harness))));
  expect(result.hiddenRecords).toEqual([hiddenRow]);

  // A revision conflict leaves the hidden copy in place.
  bridge.remove.mockRejectedValueOnce(new Error("NATIVE_EDITOR_DRAFT_REVISION_CONFLICT"));
  await act(async () => {
    await expect(result.remove(hiddenRow)).rejects.toThrow("NATIVE_EDITOR_DRAFT_REVISION_CONFLICT");
  });
  expect(result.hiddenRecords).toEqual([hiddenRow]);

  // Confirmed removal calls removeEditorDraftRecovery with exact revision+digest and drops only that copy.
  await act(async () => result.remove(hiddenRow));
  const { ownerId, documentId, revision, payloadDigest } = hiddenRow;
  expect(bridge.remove).toHaveBeenLastCalledWith({ ownerId, documentId, revision, payloadDigest });
  expect(result.hiddenRecords).toEqual([]);
  expect(result.records).toEqual([row()]);
  expect(result.pendingKeys.size).toBe(0);
});

it("classifies nine concurrent restore requests with zero open tabs as busy-queue and separates memory limits from tab capacity (#2193)", async () => {
  const rows = Array.from({ length: 9 }, (_, index) => row(`concurrent-${index}`));
  bridge.list.mockResolvedValueOnce(page(rows));
  await mount();

  // Wire bridge.prepare to a real createEditorDraftRecovery instance whose IPC read stays pending
  // so 8 concurrent operations fill the active queue while zero recovery tabs are open.
  const rejectPending: Array<(error: Error) => void> = [];
  const realRecovery = createEditorDraftRecovery({
    available: () => true,
    invoke: <T>() =>
      new Promise<T>((_resolve, reject) => {
        rejectPending.push(reject);
      }),
  });
  bridge.prepare.mockImplementation((source, target) =>
    realRecovery.prepareEditorDraftRestore(source, target),
  );

  let requests!: Promise<void>[];
  try {
    act(() => {
      requests = rows.map((entry) => result.restore(entry));
    });
    const ninthKey = editorDraftRecoveryKey(rows[8]!);
    await expect(requests[8]).rejects.toMatchObject({ code: "capacity", capacityKind: "busy" });
    expect(openTargets.size).toBe(0);
    await vi.waitFor(() => {
      expect(result.errorReasons.get(ninthKey)).toBe("busy-queue");
    });
    expect(result.errorReasons.get(ninthKey)).not.toBe("capacity");

    // Memory budget exhaustion is classified separately from open-tab capacity.
    bridge.prepare.mockRejectedValueOnce(new EditorDraftRecoveryError("capacity", "memory"));
    await act(async () => {
      await expect(result.restore(rows[8]!)).rejects.toThrow("capacity");
    });
    expect(result.errorReasons.get(ninthKey)).toBe("memory");
  } finally {
    await act(async () => {
      for (const reject of rejectPending) reject(new Error("test cleanup"));
      await Promise.allSettled(requests);
    });
  }
});
