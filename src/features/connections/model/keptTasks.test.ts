// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions";
import { forgetDeletedSessionTasks } from "../../tasks/public/sessionTaskReceipts";
import type { OptimisticTurn } from "./remoteSessionTypes";

const host = vi.hoisted(() => ({ rows: new Map<string, unknown>(), down: false }));
const binding = vi.hoisted(() => ({ chat: undefined as string | undefined }));
vi.mock("./localHost", async (original) => ({
  ...(await original<typeof import("./localHost")>()),
  localHostRequest: async (method: string, params: { sessionId: string; draft: unknown }) => {
    if (host.down) throw new Error("This computer's Host is unavailable.");
    if (method === "composerDrafts.set")
      host.rows.set(params.sessionId, structuredClone(params.draft));
    if (method === "composerDrafts.clear") host.rows.delete(params.sessionId);
    return { drafts: [...host.rows].map(([sessionId, draft]) => ({ sessionId, draft })) };
  },
}));
vi.mock("./connections", async (original) => ({
  ...(await original<typeof import("./connections")>()),
  remoteSessionFor: () => binding.chat,
}));
vi.mock("./sessionExecutionBinding", async (original) => ({
  ...(await original<typeof import("./sessionExecutionBinding")>()),
  hostSessionBinding: () => undefined,
  hostExecutionProject: () => undefined,
}));
vi.mock("./sessionMachineTarget", async (original) => ({
  ...(await original<typeof import("./sessionMachineTarget")>()),
  remoteSessionProject: ({ cwd }: Session) => (cwd ? { environmentId: "env" } : undefined),
}));

import {
  beginTaskSend,
  clearKeptTask,
  discardRunningTasks,
  endTaskSend,
  hasKeptTask,
  hasRunningTask,
  isTaskStillKept,
  keepTask,
  keptTaskRequest,
  type TaskSend,
} from "./keptTasks";
import {
  resetUnsentMessagesForTests,
  syncUnsentMessages,
  unsentMessages,
} from "./unsentMessageStore";

const sends: TaskSend[] = [];
const begin = (id = "chat", text = "/task Fix it", request = "Fix it") => {
  const session = { id, cwd: "/shop", harness: "claude", model: "claude:test" };
  const send = beginTaskSend(session as Session, "tab", text, request)!;
  sends.push(send);
  return send;
};
const list = (chat = "chat") => unsentMessages("env", chat);

beforeEach(() => {
  resetUnsentMessagesForTests();
  window.localStorage.clear();
  host.rows.clear();
  host.down = false;
  binding.chat = undefined;
});
afterEach(() => {
  for (const send of sends.splice(0)) endTaskSend(send);
  resetUnsentMessagesForTests();
  vi.restoreAllMocks();
});

it("keeps same-text retries separate when they carry different files", () => {
  const file = {
    id: "a",
    name: "test.png",
    size: 1,
    mimeType: "image/png",
    kind: "image" as const,
  };
  const first = { ...begin(), attachments: [file] };
  const second = { ...begin(), attachments: [{ ...file, id: "b" }] };
  expect(keepTask(first, "Offline", false)).toBe(true);
  expect(hasKeptTask(second)).toBe(false);
  expect(keepTask(second, "Offline", false)).toBe(true);
  expect(
    list()
      .map(({ turn }) => turn.attachments[0].id)
      .sort(),
  ).toEqual(["a", "b"]);
});

it("keeps the text with its chat and reason, also after a restart", async () => {
  expect(keepTask(begin(), "The Host is away", false)).toBe(true);
  expect(list()).toMatchObject([{ turn: { text: "/task Fix it" }, reason: "The Host is away" }]);
  await vi.waitFor(() => expect(host.rows.size).toBe(1));
  resetUnsentMessagesForTests();
  await syncUnsentMessages();
  expect(list()).toMatchObject([{ turn: { text: "/task Fix it" }, reason: "The Host is away" }]);
});

it("keeps the same request once, with its latest reason", () => {
  keepTask(begin(), "First", false);
  const { commandId } = list()[0].turn;
  keepTask(begin("chat", "/task  Fix it"), "Second", true);
  expect(list()).toMatchObject([{ turn: { commandId }, reason: "Second" }]);
  keepTask(begin("chat", "/task Other", "Other"), "Third", true);
  expect(list()).toHaveLength(2);
});

it("keeps it in the chat its tab got meanwhile", () => {
  const send = begin("tab");
  binding.chat = "new-chat";
  expect(keepTask(send, "Failed", false)).toBe(true);
  expect(list("tab")).toEqual([]);
  expect(list("new-chat")).toHaveLength(1);
  expect(hasKeptTask(send)).toBe(true);
});

it("doesn't bring back a deleted chat, but keeps the text in its open tab", () => {
  const send = begin();
  forgetDeletedSessionTasks("env", "sessions.delete", { sessionId: "chat" });
  expect(keepTask(send, "Failed", false)).toBe(false);
  expect(list()).toEqual([]);
  expect(keepTask(send, "Failed", true)).toBe(true);
  expect(list()).toEqual([]);
  expect(list("tab")).toHaveLength(1);
});

it("shows a message that could not be saved", async () => {
  host.down = true;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(keepTask(begin(), "Failed", false)).toBe(true);
  await vi.waitFor(() => expect(list()[0].saveError).toContain("unavailable"));
});

it("removes only this request, and fails when its row can't be cleared", async () => {
  const send = begin();
  keepTask(send, "Failed", false);
  keepTask(begin("chat", "/task Other", "Other"), "Failed", false);
  await vi.waitFor(() => expect(host.rows.size).toBe(2));
  await clearKeptTask(send);
  expect(list()).toMatchObject([{ turn: { text: "/task Other" } }]);
  expect(host.rows.size).toBe(1);
  expect(clearKeptTask(send)).toBeUndefined();

  const other = begin("chat", "/task Other", "Other");
  host.down = true;
  await expect(clearKeptTask(other)).rejects.toThrow("unavailable");
});

it("sees that another window sent or deleted the message", async () => {
  const send = begin();
  keepTask(send, "Failed", false);
  await vi.waitFor(() => expect(host.rows.size).toBe(1));
  expect(await isTaskStillKept(send)).toBe(true);
  host.rows.clear();
  expect(await isTaskStillKept(send)).toBe(false);
});

it("follows a running task, and keeps nothing once its tab was given up", () => {
  const send = begin("tab");
  expect(hasRunningTask("tab")).toBe(true);
  expect(hasRunningTask("other")).toBe(false);
  discardRunningTasks("tab");
  expect(hasRunningTask("tab")).toBe(false);
  expect(keepTask(send, "Failed", false)).toBe(false);
  const next = begin("tab");
  expect(hasRunningTask("tab")).toBe(true);
  endTaskSend(next);
  expect(hasRunningTask("tab")).toBe(false);
});

it("starts nothing while the chat's Host is unknown", () => {
  const session = { id: "chat", cwd: "", harness: "claude", model: "" } as Session;
  expect(beginTaskSend(session, "tab", "/task Fix it", "Fix it")).toBeUndefined();
  expect(hasRunningTask("tab")).toBe(false);
});

it("takes only the owner's own /task text", () => {
  const turn: OptimisticTurn = {
    commandId: "id",
    text: "/task Fix it",
    attachments: [],
    intent: "default",
    startedAt: 1,
    turnModel: { harness: "codex", id: "codex:test", name: "Test" },
  };
  expect(keptTaskRequest(turn)).toBe("Fix it");
  expect(keptTaskRequest({ ...turn, agentText: true })).toBeUndefined();
  expect(keptTaskRequest({ ...turn, intent: "plan" })).toBeUndefined();
  expect(keptTaskRequest({ ...turn, text: "/epic Fix it" })).toBeUndefined();
  expect(keptTaskRequest({ ...turn, text: "/task" })).toBeUndefined();
  expect(keptTaskRequest({ ...turn, text: "Fix it" })).toBeUndefined();
});
