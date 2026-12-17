import { afterEach, beforeEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  reads: 0,
  down: false,
  chats: {} as Record<string, string>,
}));
vi.mock("../../connections/public/connections", () => ({
  remoteSessionFor: (tab: string) => host.chats[tab],
}));
vi.mock("../../connections/public/localHost", () => ({
  localHostRequest: async (method: string, params: { sessionId: string; draft: unknown }) => {
    if (host.down) throw new Error("This computer's Host is unavailable.");
    if (method === "composerDrafts.list") host.reads++;
    if (method === "composerDrafts.set") host.rows.set(params.sessionId, params.draft);
    if (method === "composerDrafts.clear") host.rows.delete(params.sessionId);
    return { drafts: [...host.rows].map(([sessionId, draft]) => ({ sessionId, draft })) };
  },
}));

const request = { blockId: "row", agentId: "agent", messageId: "one", text: "Check the shop" };
/** A module without this window's memory, like another window. */
async function openWindow() {
  vi.resetModules();
  const drafts = await import("./draftCache");
  return { drafts, requests: (await import("./subagentRelaySaved")).relayRequests };
}

beforeEach(() => {
  host.rows.clear();
  host.reads = 0;
  host.down = false;
  host.chats = { tab: "chat" };
});
afterEach(() => vi.unstubAllGlobals());

it("checks settled marks and restores a request from the same draft read", async () => {
  const { requests } = await openWindow();
  await requests.save("tab", request);
  expect(await requests.find("tab", "row")).toEqual(request);
  expect(host.reads).toBe(1);
});

it("removes a request whose tab was closed or cleared during the send", async () => {
  const { drafts, requests } = await openWindow();
  await requests.save("tab", request);
  expect([...host.rows.keys()]).toEqual(["unsent:relay-one:chat"]);
  host.chats = {};
  await requests.remove("tab", "one");
  expect(host.rows.size).toBe(0);
  expect(drafts.hasUnsentComposerDraft("chat")).toBe(false);
  host.chats = { tab: "chat" };
  expect(await requests.find("tab", "row")).toBeUndefined();
});

it("removes only the request with that exact id", async () => {
  const { requests } = await openWindow();
  for (const row of ["unsent:relay-one-more:chat", "unsent:one:chat", "one"])
    host.rows.set(row, {});
  await requests.save("tab", request);
  await requests.remove("tab", "one");
  expect([...host.rows.keys()]).toEqual(["unsent:relay-one-more:chat", "unsent:one:chat", "one"]);
});

it("tells a settled request from rows that cannot be read", async () => {
  const { requests } = await openWindow();
  await requests.save("tab", request);
  host.chats = {};
  expect(await requests.isSaved("one")).toBe(true);
  expect(await requests.isSaved("on")).toBe(false);
  host.down = true;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(requests.isSaved("one")).rejects.toThrow("unavailable");
  await expect(requests.remove("tab", "one")).rejects.toThrow("unavailable");
  await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  warn.mockRestore();
});

it("takes away the unsent mark when another window removed the request", async () => {
  const { drafts, requests } = await openWindow();
  await requests.save("tab", request);
  expect(await requests.find("tab", "row")).toEqual(request);
  expect(drafts.hasUnsentComposerDraft("chat")).toBe(true);
  host.rows.clear();
  expect(await requests.find("tab", "row")).toBeUndefined();
  expect(drafts.hasUnsentComposerDraft("chat")).toBe(false);
});

it("runs a step once, with the lock of its request or without locks", async () => {
  const { requests } = await openWindow();
  const step = vi.fn(async () => {});
  vi.stubGlobal("navigator", {});
  await requests.exclusive("one", step);
  expect(step).toHaveBeenCalledOnce();

  const lock = vi.fn(async (_name: string, run: () => Promise<void>) => run());
  vi.stubGlobal("navigator", { locks: { request: lock } });
  step.mockRejectedValueOnce(new Error("failed"));
  await expect(requests.exclusive("one", step)).rejects.toThrow("failed");
  expect(lock).toHaveBeenCalledExactlyOnceWith("bycoda.subagent-relay:one", expect.any(Function));
  expect(step).toHaveBeenCalledTimes(2);

  lock.mockRejectedValueOnce(new Error("no locks here"));
  await requests.exclusive("one", step);
  expect(step).toHaveBeenCalledTimes(3);
});
