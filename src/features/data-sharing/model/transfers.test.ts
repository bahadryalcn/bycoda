// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createSharingHistory } from "./sharingHistory";
import {
  createTransferQueue,
  jsonSharingFile,
  type SharingDetails,
  type SharingMode,
  type SharingPermission,
} from "./transfers";

const details: SharingDetails = {
  kind: "diagnostics",
  destination: "https://account.test/v1/diagnostics/reports",
  files: [jsonSharingFile("diagnostics.json", { errors: [] })],
  linkedToAccount: true,
};

const fixed = (mode: SharingMode): SharingPermission => ({ load: () => mode, save: () => true });

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

it("shows the same payload in history after approval", async () => {
  const queue = createTransferQueue();
  queue.accountChanged("account-a");
  const send = vi.fn(async () => undefined);
  const first = queue.run(details, fixed("ask"), send);
  expect(send).not.toHaveBeenCalled();
  expect(queue.pending()).toMatchObject(details);
  queue.pending()?.decide(true);
  expect(await first).toBe(true);
  expect(queue.history()[0]).toMatchObject(details);
  const second = queue.run(details, fixed("ask"), send);
  queue.pending()?.decide(true);
  await second;
  expect(queue.history()).toHaveLength(2);
});

it("sends every time without asking again and still leaves a receipt", async () => {
  const queue = createTransferQueue();
  queue.accountChanged("account-a");
  const send = vi.fn(async () => undefined);
  for (const kind of ["statistics", "tokens", "diagnostics"] as const) {
    const result = queue.run({ ...details, kind }, fixed("auto"), send);
    expect(queue.pending()).toBeNull();
    expect(await result).toBe(true);
  }
  expect(send).toHaveBeenCalledTimes(3);
  expect(queue.history()).toHaveLength(3);
});

it("restores metadata after restart and scopes it to its account", async () => {
  const queue = createTransferQueue(createSharingHistory(true));
  queue.accountChanged("account-a");
  await queue.run(details, fixed("auto"), async () => undefined);
  const restored = createTransferQueue(createSharingHistory(true));
  const stop = restored.subscribeHistory(() => undefined);
  restored.accountChanged("account-b");
  expect(restored.history()).toHaveLength(0);
  restored.accountChanged("account-a");
  expect(restored.history()[0]).toMatchObject({
    kind: details.kind,
    destination: details.destination,
    linkedToAccount: true,
    sentAt: expect.any(Number),
  });
  expect(restored.history()[0]?.files).toBeUndefined();
  restored.accountChanged(null);
  expect(restored.history()).toHaveLength(0);
  stop();
});

it("records only confirmed deliveries", async () => {
  const queue = createTransferQueue();
  queue.accountChanged("account-a");
  const send = vi.fn(async () => undefined);
  const lifetime = new AbortController();
  const canceled = queue.run(details, fixed("ask"), send, lifetime.signal);
  lifetime.abort();
  expect(await canceled).toBe(false);
  expect(await queue.run(details, fixed("off"), send)).toBe(false);
  expect(send).not.toHaveBeenCalled();
  const approved = queue.run(details, fixed("ask"), send);
  queue.pending()?.decide(true);
  expect(await approved).toBe(true);
  expect(queue.history()).toHaveLength(1);
  const failed = queue.run(details, fixed("ask"), async () => {
    throw new Error("offline");
  });
  queue.pending()?.decide(true);
  await expect(failed).rejects.toThrow("offline");
  expect(queue.history()).toHaveLength(1);
});

it("Always send persists the category mode through the review's permission", async () => {
  const queue = createTransferQueue();
  let mode: SharingMode = "ask";
  const permission: SharingPermission = {
    load: () => mode,
    save: (next) => {
      mode = next;
      return true;
    },
  };
  const result = queue.run({ ...details, kind: "statistics" }, permission, async () => undefined);
  expect(queue.pending()?.save("auto")).toBe(true);
  queue.pending()?.decide(true);
  expect(await result).toBe(true);
  expect(mode).toBe("auto");
});

it("reconciles a queued report with the permission chosen during onboarding", async () => {
  const queue = createTransferQueue();
  queue.accountChanged("account-a");
  let mode: SharingMode = "ask";
  let onChange: (() => void) | undefined;
  const send = vi.fn(async () => undefined);
  const result = queue.run(
    details,
    {
      load: () => mode,
      save: () => true,
      subscribe: (listener) => {
        onChange = listener;
        return () => {
          onChange = undefined;
        };
      },
    },
    send,
  );
  expect(queue.pending()).not.toBeNull();
  mode = "auto";
  onChange?.();
  expect(await result).toBe(true);
  expect(queue.pending()).toBeNull();
  expect(send).toHaveBeenCalledOnce();
  expect(queue.history()).toHaveLength(1);
});
