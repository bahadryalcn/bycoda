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

it("changes read and archive state only with the owner's explicit confirmation", async () => {
  const request = vi.fn();
  const scope = { accountId: "a", accountRevision: 2 };
  const threads = [{ threadId: "t", through: 5 }];
  for (const operation of [
    { action: "message-mark-read", ...scope, threads },
    { action: "message-archive", ...scope, threads },
    { action: "message-unarchive", ...scope, undo: "token" },
  ]) {
    const call = (confirm?: string) =>
      handleInboxRpc(
        { providerInbox: { request } } as unknown as Parameters<typeof handleInboxRpc>[0],
        {
          input: { method: "inbox.provider.request" },
          tokenHash: "phone",
          domainContext: {},
          params: { ...operation, requestId: "state", confirm },
        } as unknown as Parameters<typeof handleInboxRpc>[1],
      );
    request.mockClear();
    await expect(call()).rejects.toThrow(/explicit owner/);
    await expect(call("SEND_MESSAGE_REPLY")).rejects.toThrow(/explicit owner/);
    expect(request).not.toHaveBeenCalled();
    await call("CHANGE_MESSAGE_STATE");
    expect(request).toHaveBeenCalledWith("phone", "state", operation, undefined);
  }
});

it("forwards managed flag only for providers discovery and validates scope and type", async () => {
  const request = vi.fn(async () => ({ id: "job-1", state: "queued" }));
  const projects = vi.fn(async () => [{ id: "proj-1", cwd: "/work/repo" }]);
  const call = (params: Record<string, unknown>) =>
    handleInboxRpc(
      {
        providerInbox: { request },
        engine: { store: { projects } },
      } as unknown as Parameters<typeof handleInboxRpc>[0],
      {
        input: { method: "inbox.provider.request" },
        tokenHash: "desktop-owner",
        domainContext: {},
        params,
      } as unknown as Parameters<typeof handleInboxRpc>[1],
    );

  await call({
    action: "providers",
    managed: true,
    projectId: "proj-1",
    requestId: "req-1",
    extra: "drop-me",
  });
  expect(request).toHaveBeenLastCalledWith(
    "desktop-owner",
    "req-1",
    { action: "providers", managed: true },
    undefined,
  );

  await call({ action: "providers", managed: false, requestId: "req-2" });
  expect(request).toHaveBeenLastCalledWith(
    "desktop-owner",
    "req-2",
    { action: "providers" },
    undefined,
  );

  await call({ action: "providers", requestId: "req-3" });
  expect(request).toHaveBeenLastCalledWith(
    "desktop-owner",
    "req-3",
    { action: "providers" },
    undefined,
  );

  await expect(
    call({ action: "providers", managed: true, projectId: "foreign-project", requestId: "req-4" }),
  ).rejects.toThrow(/does not belong/);
  await expect(call({ action: "providers", managed: "yes", requestId: "req-5" })).rejects.toThrow(
    /Invalid inbox managed flag/,
  );
  await expect(call({ action: "list", managed: true, requestId: "req-6" })).rejects.toThrow(
    /Invalid inbox managed flag/,
  );
  await expect(
    call({ action: "message-accounts", managed: true, requestId: "req-7" }),
  ).rejects.toThrow(/Invalid inbox managed flag/);
  expect(request).toHaveBeenCalledTimes(3);
});
