import { expect, it, vi } from "vitest";
import { resolveMessageReference } from "./resolveMessageReference";
import { listMessagingAccounts } from "./messagingApi";
import { dropMessagingAccount, isAccountLive } from "./messagingCache";
import type { MessageThreadReference } from "../../../shared/model/integrationLinks";
import type { MessagingAccount } from "./messagingTypes";

vi.mock("./messagingApi", () => ({ listMessagingAccounts: vi.fn() }));

const target: MessageThreadReference = {
  source: "message",
  provider: "email",
  threadId: "e:deadbeef",
  accountId: "98271171-e86e-4bb6-b92a-de2807bf97b3",
  revision: 42,
};
const account: MessagingAccount = {
  id: target.accountId,
  label: "Studio",
  identity: "me@example.com",
  provider: "email",
  config: {},
  connected: true,
  createdAt: 4,
  updatedAt: 42,
};

it("reads the addressed thread through the exact connected account", async () => {
  vi.mocked(listMessagingAccounts).mockResolvedValue([account]);
  const result = await resolveMessageReference(target, new AbortController().signal);
  expect(result.account).toBe(account);
  expect(result.thread).toMatchObject({
    accountId: account.id,
    id: target.threadId,
    provider: "email",
  });
});

it.each([
  { connected: false },
  { updatedAt: 43 },
  { provider: "slack" as const },
  { id: "04c21eea-3939-4d80-abe6-342a12ef0679" },
])("rejects an account outside the link authority (%j)", async (override) => {
  vi.mocked(listMessagingAccounts).mockResolvedValue([{ ...account, ...override }]);
  await expect(resolveMessageReference(target, new AbortController().signal)).rejects.toThrow();
});

it("discards account results after a tab closes", async () => {
  const abort = new AbortController();
  vi.mocked(listMessagingAccounts).mockImplementationOnce(async () => {
    abort.abort();
    return [account];
  });
  await expect(resolveMessageReference(target, abort.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("does not let an outstanding linked authorization restore a revoked account", async () => {
  vi.mocked(listMessagingAccounts).mockImplementationOnce(async () => {
    dropMessagingAccount(account.id);
    return [account];
  });
  await expect(resolveMessageReference(target, new AbortController().signal)).rejects.toThrow();
  expect(isAccountLive(account.id)).toBe(false);
});
