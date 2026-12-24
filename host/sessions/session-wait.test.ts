import { expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  sessionConversationToolCatalog,
  validateSessionConversationTool,
} from "../conversation/conversation-tools";
import { waitForSessions } from "./session-wait";

function fixture() {
  const waiting = new Set(["a", "b"]);
  const events = new EventTarget();
  const signal = new AbortController();
  const visible = vi.fn(async () => {});
  const ports = {
    provider: "codex",
    projectId: "p",
    visible,
    signal: signal.signal,
    authorized: vi.fn(async () => true),
    subscribe(wake: () => void) {
      events.addEventListener("change", wake);
      return () => events.removeEventListener("change", wake);
    },
    session: async (id: string) =>
      ({
        projectId: id === "foreign" ? "q" : "p",
        status: waiting.has(id) ? "running" : "idle",
        session: {
          id,
          title: id,
          pendingOwnerApproval: id === "input",
          blocks: [
            { role: "user", text: "question" },
            { role: "assistant", text: "public" },
            { role: "assistant", text: "secret", internal: true },
          ],
        },
      }) as unknown as HostSession,
  };
  return {
    ports,
    signal,
    finish(id: string) {
      waiting.delete(id);
      events.dispatchEvent(new Event("change"));
    },
  };
}

it("offers read-only wait for one to sixteen distinct IDs", () => {
  expect(
    sessionConversationToolCatalog().find((t) => t.action === "sessions.wait")?.annotations
      .readOnlyHint,
  ).toBe(true);
  for (const sessionIds of [[], ["a", "a"], Array.from({ length: 17 }, (_, i) => String(i))])
    expect(() => validateSessionConversationTool("sessions.wait", { sessionIds })).toThrow();
  validateSessionConversationTool("sessions.wait", { sessionIds: ["a"], projectId: "other" });
});

it("wakes for any or all and only returns visible replies", async () => {
  const { ports, finish } = fixture();
  const sessionIds = ["a", "b"];
  const all = waitForSessions({ sessionIds }, ports);
  const any = waitForSessions({ sessionIds, until: "any" }, ports);
  await vi.waitFor(() => expect(ports.authorized).toHaveBeenCalledTimes(4));
  finish("a");
  expect((await any).sessions).toMatchObject([
    { status: "finished", lastReply: "public" },
    { status: "running" },
  ]);
  finish("b");
  expect((await all).sessions.map((s) => s.status)).toEqual(["finished", "finished"]);
});

it("rereads at most once a second while the Host keeps writing", async () => {
  const { ports, finish } = fixture();
  const read = vi.spyOn(ports, "session");
  const result = waitForSessions({ sessionIds: ["a"] }, ports);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  for (let write = 0; write < 20; write++) {
    finish("unrelated");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  finish("a");
  expect((await result).settled).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
});

it("settles on owner input and refuses another project's conversation", async () => {
  const { ports } = fixture();
  await expect(waitForSessions({ sessionIds: ["input"] }, ports)).resolves.toMatchObject({
    settled: true,
    sessions: [{ needsInput: true }],
  });
  await expect(waitForSessions({ sessionIds: ["foreign"] }, ports)).rejects.toThrow(
    "another project",
  );
});

it("shortens timeout and rechecks visibility", async () => {
  vi.useFakeTimers();
  try {
    const { ports } = fixture();
    ports.provider = "other";
    const result = waitForSessions({ sessionIds: ["a"], timeoutSeconds: 999 }, ports);
    await vi.advanceTimersByTimeAsync(50000);
    expect((await result).settled).toBe(false);
    expect(ports.visible).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("aborts on disconnection and rejects revoked authority after waking", async () => {
  const { ports, finish, signal } = fixture();
  const result = waitForSessions({ sessionIds: ["a"] }, ports);
  await vi.waitFor(() => expect(ports.authorized).toHaveBeenCalledTimes(2));
  ports.authorized.mockResolvedValue(false);
  finish("a");
  await expect(result).rejects.toThrow("revoked");
  ports.authorized.mockResolvedValue(true);
  const next = waitForSessions({ sessionIds: ["b"] }, ports);
  signal.abort();
  await expect(next).rejects.toThrow();
});
