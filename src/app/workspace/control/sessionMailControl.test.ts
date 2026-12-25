import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { readSessionMail } from "./sessionMailControl";
import { mailMentionOptions } from "../../../features/messaging/public/mailMentions";

const locked = new Set<string>();
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../features/group-lock/public/projectLock", () => ({
  getGroupLockView: () => ({ storageAvailable: true, lock: { lockedGroupIds: locked } }),
}));
vi.mock("../../../features/messaging/model/messagingProviders", () => ({
  isMessagingProviderEnabled: () => true,
}));

const account = {
  id: "01234567-abcd-4321-abcd-012345678901",
  identity: "me@example.org",
  provider: "email",
  connected: true,
  updatedAt: 42,
};
const hash = "a".repeat(32);
const ref = account.id + "_42_" + hash;
const thread = {
  id: "e:" + hash,
  accountId: account.id,
  provider: "email",
  title: "Invoice",
  participants: ["Ada"],
  preview: "order",
  updatedAt: 10,
};
beforeEach(() => {
  locked.clear();
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command) => {
      if (command === "messaging_list_accounts")
        return [account, { ...account, id: "slack", provider: "slack" }];
      if (command === "messaging_list_threads") return [thread, { ...thread, accountId: "other" }];
      if (command === "messaging_thread_messages")
        return {
          messages: [
            {
              threadId: thread.id,
              author: "Ada",
              body: "Invoice details",
              emailContent: { html: "secret-html" },
            },
            { threadId: "other", body: "private" },
          ],
        };
      throw new Error(command);
    });
});

it("offers recent matching email and reads only the selected plain text with the account revision", async () => {
  const [search] = await readSessionMail("sessionMail.search", { query: "ada invoice" });
  expect(search).toEqual({
    items: [{ token: "@mail:" + ref, title: "Invoice", subtitle: "Ada · me@example.org" }],
  });
  expect(invoke).toHaveBeenCalledTimes(3);
  const page = await readSessionMail("sessionMail.read", { ref: "@mail:" + ref });
  expect(page).toEqual([{ title: "me@example.org · Ada", body: "Ada\nInvoice details" }]);
  expect(invoke).toHaveBeenCalledWith("messaging_thread_messages", {
    accountId: account.id,
    accountRevision: 42,
    threadId: thread.id,
    before: null,
  });
  expect(
    await readSessionMail("mailMentions.read", { refs: [ref, ref.replace("_42_", "_43_")] }),
  ).toEqual([page[0], null]);
});

it("rejects writes, malformed references, cancelled requests and locked mail before fetching", async () => {
  await expect(readSessionMail("mail.send", { ref })).rejects.toThrow();
  await expect(readSessionMail("sessionMail.read", { ref: "bad" })).rejects.toThrow();
  await expect(mailMentionOptions("", AbortSignal.abort())).rejects.toThrow();
  locked.add("one");
  await expect(readSessionMail("sessionMail.search", {})).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

it("reuses a recent list while typing and includes the subject in the selected context", async () => {
  const live = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) =>
    command === "messaging_cached_threads"
      ? { threads: [thread], savedAt: Date.now() }
      : live(command, args),
  );
  expect(await mailMentionOptions("invoice", new AbortController().signal)).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalledWith("messaging_list_threads", expect.anything());
  expect(await readSessionMail("sessionMail.read", { ref })).toMatchObject([
    { title: "me@example.org · Invoice" },
  ]);
});

it("drops a late page after a lock", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce([account])
    .mockResolvedValueOnce(null)
    .mockImplementationOnce(async () => {
      locked.add("one");
      return { messages: [{ threadId: thread.id, body: "secret" }] };
    });
  await expect(readSessionMail("sessionMail.read", { ref })).rejects.toThrow();
});
