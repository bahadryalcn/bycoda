import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dropMessagingAccount, syncMessagingAccounts } from "../model/messagingCache";
import type { MessagingAccount } from "../model/messagingTypes";
import { watchMailbox } from "./useMailboxWatch";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const account: MessagingAccount = {
  id: "mail",
  identity: "me@example.test",
  label: "Mail",
  provider: "email",
  connected: true,
  createdAt: 1,
  updatedAt: 2,
  config: {},
};

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  syncMessagingAccounts([account]);
});

afterEach(() => {
  dropMessagingAccount(account.id);
  vi.useRealTimers();
});

it("does not connect on quick switches or retry unsupported IDLE", async () => {
  const refresh = vi.fn();
  for (let i = 0; i < 10; i++) watchMailbox(account, refresh)();
  invoke.mockResolvedValue(false);
  const stop = watchMailbox(account, refresh);
  await vi.advanceTimersByTimeAsync(70_000);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  stop();
});

it("refreshes only the changed account and cancels the next wait on purge", async () => {
  const refresh = vi.fn();
  let finish!: (changed: boolean) => void;
  invoke
    .mockResolvedValueOnce(true)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(undefined);
  watchMailbox(account, refresh);
  await vi.advanceTimersByTimeAsync(7_000);
  expect(refresh).toHaveBeenCalledWith(["mail"]);
  dropMessagingAccount("mail");
  expect(invoke).toHaveBeenLastCalledWith("messaging_stop_watch", {
    accountId: "mail",
    token: invoke.mock.calls[1]![1].token,
  });
  finish(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(refresh).toHaveBeenCalledTimes(1);
});
