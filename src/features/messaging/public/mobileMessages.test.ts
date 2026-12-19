import { beforeEach, expect, it, vi } from "vitest";
import { runMobileMessage } from "./mobileMessages";
import { parseMessageOperation } from "../../inbox/model/remoteInbox";

const privacy = vi.hoisted(() => ({
  storageAvailable: true,
  lock: { lockedGroupIds: new Set<string>() },
  emailEnabled: false,
}));
vi.mock("../../group-lock/public/projectLock", () => ({ getGroupLockView: () => privacy }));
vi.mock("../model/messagingProviders", () => ({
  ALL_MESSAGING_PROVIDERS: ["email", "slack", "discord", "teams"],
  isMessagingProviderEnabled: (provider: string) =>
    provider === "slack" ||
    provider === "discord" ||
    (provider === "email" && privacy.emailEnabled),
}));
vi.mock("../model/messagingCache", () => ({ messagingPurgeGeneration: () => 0 }));
const account = { id: "a", provider: "slack", label: "Team", identity: "Sam", updatedAt: 2 };
const target = { accountId: "a", accountRevision: 2, threadId: "C1" };
const message = {
  id: "m",
  threadId: "C1",
  body: "hello",
  html: "secret",
  attachments: [{ name: "note", size: 10, data: "secret" }],
};
const invoke = vi.fn();
beforeEach(() => {
  privacy.emailEnabled = false;
  privacy.lock.lockedGroupIds.clear();
  invoke.mockReset().mockResolvedValueOnce([
    { ...account, connected: true, config: "secret" },
    { ...account, provider: "email", connected: true },
  ]);
});
it("returns only enabled account identities", async () => {
  expect(await runMobileMessage({ action: "message-accounts" }, "id", invoke)).toEqual({
    accounts: [account],
  });
});
it("omits rich content, bytes and messages from other threads", async () => {
  invoke.mockResolvedValueOnce({
    messages: [message, { ...message, threadId: "elsewhere" }],
    earlier: "before",
  });
  const page = await runMobileMessage({ action: "message-page", ...target }, "id", invoke);
  expect(page).toMatchObject({
    messages: [{ body: "hello", attachments: [{ name: "note", size: 10 }] }],
    earlier: "before",
  });
  expect(JSON.stringify(page)).not.toContain("secret");
});
it("passes a stable job ID and account revision for replies", async () => {
  invoke.mockResolvedValueOnce(message);
  const operation = parseMessageOperation({
    action: "message-reply",
    ...target,
    body: "hello",
    cc: "secret",
  });
  await runMobileMessage(operation, "same", invoke);
  expect(invoke).toHaveBeenLastCalledWith("messaging_reply", {
    ...target,
    body: "hello",
    requestId: "same",
  });
  expect(() => parseMessageOperation({ ...operation, body: " " })).toThrow();
});
it("blocks expired jobs, stale revisions and locks during a read", async () => {
  const operation = { action: "message-page", ...target } as const;
  await expect(runMobileMessage(operation, "id", invoke, 1)).rejects.toThrow(/expired/);
  await expect(
    runMobileMessage({ ...operation, accountRevision: 1 }, "id", invoke),
  ).rejects.toThrow(/Reconnect/);
  invoke.mockResolvedValueOnce([{ ...account, connected: true }]).mockImplementationOnce(() => {
    privacy.lock.lockedGroupIds.add("private");
    return { messages: [message] };
  });
  await expect(runMobileMessage(operation, "id", invoke)).rejects.toThrow(/Unlock/);
});
it("sends a new email via messaging_send_mail and preserves sanitized emailContent", async () => {
  privacy.emailEnabled = true;
  invoke
    .mockReset()
    .mockResolvedValueOnce([{ ...account, id: "mail-1", provider: "email", connected: true }]);
  const emailMsg = {
    id: "m2",
    threadId: "t2",
    author: "Owner",
    body: "Hello",
    emailContent: {
      html: "<p>Hello</p>",
      inlineImages: [
        { contentId: "img1", dataUrl: "data:image/png;base64,AAAA" },
        { contentId: "bad", dataUrl: "https://tracker.example/x.png" },
      ],
    },
    at: 5,
    outbound: true,
    attachments: [{ name: "a.pdf", size: 12, data: "secret" }],
  };
  invoke.mockResolvedValueOnce(emailMsg);
  const op = parseMessageOperation({
    action: "message-send",
    accountId: "mail-1",
    accountRevision: 2,
    to: ["dest@example.org"],
    cc: ["cc@example.org"],
    subject: "Hi",
    body: "Hello",
  });
  const result = await runMobileMessage(op, "req-send", invoke);
  expect(invoke).toHaveBeenLastCalledWith("messaging_send_mail", {
    accountId: "mail-1",
    body: "Hello",
    requestId: "req-send",
    mail: { to: ["dest@example.org"], cc: ["cc@example.org"], subject: "Hi" },
  });
  expect(result).toEqual({
    message: {
      id: "m2",
      threadId: "t2",
      author: "Owner",
      authorAddress: undefined,
      at: 5,
      body: "Hello",
      emailContent: {
        html: "<p>Hello</p>",
        inlineImages: [{ contentId: "img1", dataUrl: "data:image/png;base64,AAAA" }],
      },
      outbound: true,
      attachments: [{ name: "a.pdf", size: 12 }],
    },
  });
});

it("routes read-only managed message operations for discord/teams without exposing them to mobile", async () => {
  invoke.mockReset().mockResolvedValueOnce([
    { ...account, connected: true },
    {
      id: "d1",
      provider: "discord",
      label: "Guild",
      identity: "bot",
      updatedAt: 7,
      connected: true,
    },
  ]);
  expect(
    await runMobileMessage(
      { action: "message-managed-accounts", provider: "discord" },
      "id",
      invoke,
    ),
  ).toEqual({
    items: [{ id: "d1", provider: "discord", label: "Guild", identity: "bot", accountRevision: 7 }],
    truncated: false,
  });
});
