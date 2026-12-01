import { beforeEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  down: false,
  chats: {} as Record<string, string>,
}));
vi.mock("../../connections/public/connections", () => ({
  remoteSessionFor: (tab: string) => host.chats[tab],
}));
vi.mock("../../connections/public/localHost", () => ({
  localHostRequest: async (method: string, params: { sessionId: string; draft: unknown }) => {
    if (host.down) throw new Error("This computer's Host is unavailable.");
    if (method === "composerDrafts.set")
      host.rows.set(params.sessionId, structuredClone(params.draft));
    if (method === "composerDrafts.clear") host.rows.delete(params.sessionId);
    return { drafts: [...host.rows].map(([sessionId, draft]) => ({ sessionId, draft })) };
  },
}));

const request = { blockId: "row", agentId: "agent", messageId: "message", text: "  Check  " };
/** A module without this window's memory, as after a reload. */
async function reload() {
  vi.resetModules();
  return (await import("./subagentRelayStore")).savedRelays;
}

beforeEach(() => {
  host.rows.clear();
  host.down = false;
  host.chats = { tab: "chat", reopened: "chat", other: "other-chat" };
});

it("finds the exact request after a reload, also in another tab of the same chat", async () => {
  await (await reload()).save("tab", request);
  const saved = await reload();
  expect(await saved.find("reopened", "row")).toEqual(request);
  expect(await saved.find("reopened", "another-row")).toBeUndefined();
  expect(await saved.find("other", "row")).toBeUndefined();
});

it("removes a settled request and never shows it again from an older list", async () => {
  const saved = await reload();
  await saved.save("tab", request);
  const before = structuredClone(host.rows);
  saved.remove("tab", "message");
  await vi.waitFor(() => expect(host.rows.size).toBe(0));
  host.rows = before;
  expect(await saved.find("tab", "row")).toBeUndefined();
});

it("rejects when the request cannot be saved or read", async () => {
  const saved = await reload();
  host.down = true;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(saved.save("tab", request)).rejects.toThrow("unavailable");
  await expect(saved.find("tab", "row")).rejects.toThrow("unavailable");
  await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  warn.mockRestore();
});

it("ignores drafts and damaged rows", async () => {
  const saved = await reload();
  host.rows.set("chat", { text: "A draft" });
  host.rows.set("unsent:relay-message:chat", { relay: { ...request, text: 1 } });
  expect(await saved.find("tab", "row")).toBeUndefined();
});

it("marks the chat as having unsent text until the chat is deleted", async () => {
  vi.resetModules();
  const drafts = await import("./draftCache");
  const { savedRelays } = await import("./subagentRelayStore");
  const cleared = vi.fn();
  drafts.subscribeUnsentRowClears(cleared);
  await savedRelays.save("tab", request);
  expect(drafts.hasUnsentComposerDraft("chat")).toBe(true);
  drafts.clearComposerDraft("chat");
  expect(drafts.hasUnsentComposerDraft("chat")).toBe(false);
  expect(cleared).toHaveBeenCalledWith("unsent:relay-message:chat");
});
