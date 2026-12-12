import { expect, it, vi } from "vitest";
import { handleInboxRpc } from "./rpc-inbox";

it("requires explicit confirmation for paired replies and never forwards extra recipients", async () => {
  const request = vi.fn();
  const operation = {
    action: "message-reply",
    accountId: "a",
    accountRevision: 2,
    threadId: "t",
    body: "reply",
  };
  const call = (confirm?: string) =>
    handleInboxRpc(
      { providerInbox: { request } } as unknown as Parameters<typeof handleInboxRpc>[0],
      {
        input: { method: "inbox.provider.request" },
        tokenHash: "phone",
        domainContext: {},
        params: { ...operation, requestId: "send", confirm, cc: "other" },
      } as unknown as Parameters<typeof handleInboxRpc>[1],
    );
  await expect(call()).rejects.toThrow(/explicit owner/);
  await expect(call("SEND_COMMENT")).rejects.toThrow(/explicit owner/);
  expect(request).not.toHaveBeenCalled();
  await call("SEND_MESSAGE_REPLY");
  expect(request).toHaveBeenCalledWith("phone", "send", operation, undefined);
});
