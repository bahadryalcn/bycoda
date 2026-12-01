import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OptimisticTurn } from "./remoteSessionTypes";
import { fakeLocks } from "./sendAttempts.test-support";

const host = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  refuse: undefined as undefined | ((method: string) => boolean),
  before: undefined as undefined | ((method: string) => Promise<void> | undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./localHost", () => ({
  localHostRequest: async (method: string, params: { sessionId: string; draft: unknown }) => {
    await host.before?.(method);
    if (host.refuse?.(method)) throw new Error("The disk is full.");
    if (method === "composerDrafts.set")
      host.rows.set(params.sessionId, structuredClone(params.draft));
    if (method === "composerDrafts.clear") host.rows.delete(params.sessionId);
    return { drafts: [...host.rows].map(([sessionId, draft]) => ({ sessionId, draft })) };
  },
}));

type AppWindow = typeof import("./savedSend") &
  typeof import("./unsentMessageStore") &
  typeof import("./sendAttempts");
/** A window of its own: it shares only the Host's rows and the locks. */
const openWindow = async (): Promise<AppWindow> => {
  vi.resetModules();
  return {
    ...(await import("./savedSend")),
    ...(await import("./unsentMessageStore")),
    ...(await import("./sendAttempts")),
  };
};
/** A crash ends every lock and loses everything in memory. Only the Host's rows stay. */
const restart = async () => {
  vi.stubGlobal("navigator", { locks: fakeLocks() });
  const app = await openWindow();
  await app.syncUnsentMessages();
  return app;
};

const message = (extra: Partial<OptimisticTurn> = {}): OptimisticTurn => ({
  commandId: "message",
  text: "Check the shop totals",
  attachments: [],
  intent: "default",
  startedAt: 1,
  turnModel: { harness: "codex", id: "codex:test", name: "Test" },
  ...extra,
});
const composer = { put: vi.fn((_text: string) => true), saveDraft: vi.fn(async () => {}) };
const begin = (app: AppWindow, turn = message(), retry = false) =>
  app.beginSavedSend({ environmentId: "env", chat: "tab", turn, retry, composer })!;
const listed = (app: AppWindow) => app.unsentMessages("env", "tab");

beforeEach(() => {
  host.rows.clear();
  host.refuse = undefined;
  host.before = undefined;
  composer.put.mockReset().mockReturnValue(true);
  composer.saveDraft.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { locks: fakeLocks() });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("brings back text, files, cards and mode after a crash during any wait, and sends nothing", async () => {
  const file = {
    id: "f",
    name: "shop.png",
    mimeType: "image/png",
    kind: "image" as const,
    size: 3,
    data: "AAAA",
  };
  const secondOpinion = { from: "claude", to: "codex" } as const;
  const send = begin(
    await openWindow(),
    message({ attachments: [file], intent: "plan", secondOpinion }),
  );
  expect(await send.saved).toBeUndefined();

  const app = await restart();
  expect(listed(app)).toMatchObject([
    {
      reason: "The send did not finish, so this message was not sent.",
      turn: {
        commandId: "message",
        text: "Check the shop totals",
        attachments: [{ name: "shop.png", data: "AAAA" }],
        intent: "plan",
        secondOpinion,
      },
    },
  ]);
  expect(app.sendAttemptRunning("env", "message")).toBe(false);
});

it("has the same id in both copies after a crash between the two saves", async () => {
  const first = await openWindow();
  const send = begin(first);
  expect(send.start() && (await send.admit())).toBe(true);
  // The outbox has saved it, and the app quits before the hand-over.
  const app = await restart();
  expect(listed(app).map((item) => item.turn.commandId)).toEqual(["message"]);
  await expect(app.prepareUnsentRetry("env", "message", async () => "pending")).rejects.toThrow(
    "already being sent",
  );

  // Finishing that send takes over the saved copy under the same id.
  const again = begin(app, message(), true);
  expect(again.start() && (await again.admit())).toBe(true);
  await again.handOver();
  expect(host.rows.size).toBe(0);
  expect(listed(await restart())).toEqual([]);
});

it("removes the saved copy only when the outbox has the message", async () => {
  const app = await openWindow();
  const send = begin(app);
  expect(send.start() && (await send.admit())).toBe(true);
  expect(host.rows.size).toBe(1);
  await send.handOver();
  expect(host.rows.size).toBe(0);
  expect(app.sendAttemptRunning("env", "message")).toBe(false);
});

it("does not allow a dispatch when the saved copy cannot be removed", async () => {
  const app = await openWindow();
  const send = begin(app);
  expect(send.start() && (await send.admit())).toBe(true);
  host.refuse = (method) => method === "composerDrafts.clear";
  await expect(send.handOver()).rejects.toThrow("The disk is full.");
  expect(host.rows.size).toBe(1);
  // Otherwise a later refusal by the Host would never get Try again.
  expect(app.sendAttemptRunning("env", "message")).toBe(false);
});

it("sends a message from one window only, also for Try again", async () => {
  const first = await openWindow();
  const send = begin(first);
  expect(await send.saved).toBeUndefined();

  const second = await openWindow();
  await second.syncUnsentMessages();
  const other = begin(second, message(), true);
  expect(await other.saved).toContain("already being sent");
  expect(await other.admit()).toBe(false);

  expect(send.start() && (await send.admit())).toBe(true);
  await send.handOver();
  // The other window still lists it, but its row is gone.
  const late = begin(second, message(), true);
  expect(await late.saved).toContain("already sent");
  expect(await late.admit()).toBe(false);
});

it("does not send or bring back a message that another window deleted", async () => {
  const send = begin(await openWindow());
  expect(await send.saved).toBeUndefined();
  const second = await openWindow();
  await second.syncUnsentMessages();
  await second.removeUnsentMessage("env", "message");

  expect(send.start()).toBe(true);
  expect(await send.admit()).toBe(false);
  await send.keep("Busy");
  expect(host.rows.size).toBe(0);
});

it("returns a message that cannot be saved to its composer and starts nothing", async () => {
  vi.useFakeTimers();
  host.refuse = (method) => method === "composerDrafts.set";
  const app = await openWindow();
  const send = begin(app);
  expect(await send.saved).toContain("The disk is full.");
  expect(composer.put).toHaveBeenCalledExactlyOnceWith("Check the shop totals");
  expect(listed(app)).toEqual([]);
  expect(await send.admit()).toBe(false);
});

it("says that a message is not saved when its composer cannot hold all of it", async () => {
  vi.useFakeTimers();
  host.refuse = (method) => method === "composerDrafts.set";
  const app = await openWindow();
  // A saved draft has no plan mode.
  const send = begin(app, message({ intent: "plan" }));
  expect(await send.saved).toContain("The disk is full.");
  expect(composer.put).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(listed(app)).toMatchObject([
      { saveError: "The disk is full.", reason: expect.stringContaining("could not be saved") },
    ]),
  );
  expect(app.sendAttemptRunning("env", "message")).toBe(false);
});

it("takes a waiting message back into the composer and then drops the saved copy", async () => {
  const app = await openWindow();
  const send = begin(app);
  const back = send.cancel("Taken back", true);
  // The Stop that ends the wait comes at the same time, and must not decide again.
  await send.keep("Stopped");
  expect(await back).toBe(true);
  expect(composer.put).toHaveBeenCalledOnce();
  expect(await send.admit()).toBe(false);
  await vi.waitFor(() => expect(host.rows.size).toBe(0));
  expect(composer.saveDraft).toHaveBeenCalled();
});

it("lists a message taken back when the composer has newer text", async () => {
  const app = await openWindow();
  composer.put.mockReturnValue(false);
  const send = begin(app);
  expect(await send.cancel("Taken back", true)).toBe(false);
  expect(listed(app)).toMatchObject([{ reason: "Taken back" }]);
  expect(listed(app)[0]!.returning).toBeUndefined();
  expect(await send.admit()).toBe(false);
  expect(app.sendAttemptRunning("env", "message")).toBe(false);
});

it("keeps a second opinion or a message with files as the only copy, without asking its sender", async () => {
  const file = {
    id: "f",
    name: "shop.txt",
    mimeType: "text/plain",
    kind: "file" as const,
    size: 1,
  };
  for (const extra of [
    { secondOpinion: { from: "claude", to: "codex" } as const },
    { attachments: [{ ...file, data: "QQ==" }] },
  ]) {
    host.rows.clear();
    const app = await openWindow();
    const onSendRejected = vi.fn(() => true);
    const send = begin(app, message({ ...extra, onSendRejected }));
    expect(await send.giveBack("Over the limit")).toBe(false);
    expect(onSendRejected).not.toHaveBeenCalled();
    expect(composer.put).not.toHaveBeenCalled();
    expect(listed(app)).toMatchObject([{ reason: "Over the limit" }]);
  }
});

it("cannot be cancelled once it is being prepared, and then ends with its attempt", async () => {
  const app = await openWindow();
  const send = begin(app);
  expect(send.start()).toBe(true);
  // Its upload may still run, so nothing may send it again yet.
  expect(send.cancel("Stopped", false)).toBeUndefined();
  expect(app.sendAttemptRunning("env", "message")).toBe(true);
  await send.keep("Stopped");
  expect(app.sendAttemptRunning("env", "message")).toBe(false);
  expect(await send.admit()).toBe(false);
});

it("never starts a message that was cancelled while it was still being saved", async () => {
  const send = begin(await openWindow());
  const cancelled = send.cancel("Stopped", false);
  expect(send.start()).toBe(false);
  await cancelled;
  expect(send.start()).toBe(false);
});

it("counts as being sent until the reason is saved", async () => {
  const app = await openWindow();
  const send = begin(app);
  expect(await send.saved).toBeUndefined();
  let saveReason!: () => void;
  const blocked = new Promise<void>((resolve) => {
    saveReason = resolve;
  });
  host.before = (method) => (method === "composerDrafts.set" ? blocked : undefined);
  const kept = send.keep("Over the limit");
  await new Promise((resolve) => setTimeout(resolve));
  expect(app.sendAttemptRunning("env", "message")).toBe(true);
  saveReason();
  await kept;
  expect(app.sendAttemptRunning("env", "message")).toBe(false);
  expect(listed(await restart())).toMatchObject([{ reason: "Over the limit" }]);
});
