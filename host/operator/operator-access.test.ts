import { expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type { Block } from "../../src/features/sessions/model/session";
import {
  operatorCovers,
  operatorEnabled,
  operatorRefusal,
  readOperatorMessage,
} from "./operator-access";

const ownerCommand = { id: "m1", role: "user", text: "sort the chats", bycoda: true } as Block;

function chat(patch: Record<string, unknown> = {}, session: Record<string, unknown> = {}) {
  return {
    projectId: "shop",
    revision: 4,
    ...patch,
    session: { id: "chat", runtimeMode: "auto", blocks: [ownerCommand], ...session },
  } as unknown as HostSession;
}

const message = {
  action: "sessions.message",
  input: { requestId: "r", sessionId: "other", expectedRevision: 4, text: "Please check" },
};

it("reads the command, its aliases and a request without text", () => {
  expect(readOperatorMessage("/operator sort the chats")?.text).toBe("sort the chats");
  expect(readOperatorMessage("/bycoda list notes")?.text).toBe("list notes");
  expect(readOperatorMessage("/operator")?.text).toMatch(/Explain what you can do/);
  expect(readOperatorMessage("please use /operator")).toBeUndefined();
  expect(readOperatorMessage("/operators")).toBeUndefined();
  // The skill reader must not find a command in the added context.
  expect(readOperatorMessage("/operator x")?.context).not.toMatch(/(^|\s)[/$][A-Za-z0-9]/);
});

it("never turns on from text or from another agent's message", () => {
  expect(operatorEnabled([ownerCommand])).toBe(true);
  for (const block of [
    { id: "a", role: "user", text: "/operator do it" },
    { id: "b", role: "user", text: "/mono do it" },
    { ...ownerCommand, author: { kind: "conversation", id: "x", name: "x", reason: "message" } },
    { ...ownerCommand, draft: true },
    { ...ownerCommand, internal: true },
    { ...ownerCommand, role: "assistant" },
  ] as Block[])
    expect(operatorEnabled([block])).toBe(false);
});

it("refuses managed, worker and Inbox conversations, and other modes", () => {
  expect(operatorRefusal(chat(), undefined)).toBeUndefined();
  expect(operatorRefusal(chat(), "default")).toBeUndefined();
  for (const intent of ["plan", "build", "orchestrate"])
    expect(operatorRefusal(chat(), intent)).toMatch(/not sent/);
  expect(operatorRefusal(chat({ managedBy: { assistant: true } }), "default")).toMatch(/own/);
  expect(operatorRefusal(chat({}, { orchestrationLeadId: "lead" }), "default")).toMatch(/own/);
  expect(operatorRefusal(chat({}, { inboxAsk: {} }), "default")).toMatch(/own/);
});

it("covers only its closed list of session, worktree and folder changes", async () => {
  const target = async () => chat({}, { id: "other" });
  const covers = (action: string, input: Record<string, unknown> = {}) =>
    operatorCovers({ action, input }, chat(), target);
  expect(await covers("sessions.draft")).toBe(true);
  expect(await covers("workspaces.prepare")).toBe(true);
  expect(await covers("projects.organization.patch", { change: { kind: "folderCreate" } })).toBe(
    true,
  );
  for (const kind of ["projectName", "projectGroup", "groupName", "groupMove", "unknown"])
    expect(await covers("projects.organization.patch", { change: { kind } })).toBe(false);
  for (const action of [
    "desktop.act",
    "git.commit",
    "git.push",
    "git.merge",
    "social.send",
    "sessions.configure",
    "sessions.cancel",
    "workspaces.close",
    "preferences.patch",
    "providers.quota.refresh",
    "ownerQuestions.answer",
    "commands.dispatch",
  ])
    expect(await covers(action)).toBe(false);
});

it("covers a message only to an equal or lower access mode at the reviewed revision", async () => {
  const covers = (other: HostSession, source = chat()) =>
    operatorCovers(message, source, async () => other);
  expect(await covers(chat({}, { runtimeMode: "supervised" }))).toBe(true);
  expect(await covers(chat({}, { runtimeMode: "auto" }))).toBe(true);
  expect(await covers(chat({}, { runtimeMode: "full-access" }))).toBe(false);
  expect(await covers(chat({}, { runtimeMode: "unknown" }))).toBe(false);
  expect(await covers(chat({ revision: 5 }))).toBe(false);
  expect(await covers(chat({ projectId: "other-project" }))).toBe(false);
  expect(
    await operatorCovers(message, chat(), async () => {
      throw new Error("Session not found");
    }),
  ).toBe(false);
});

it("covers nothing while off, in a plan turn or in a managed conversation", async () => {
  const target = vi.fn(async () => chat({}, { runtimeMode: "supervised" }));
  const planTurn = { id: "m2", role: "user", text: "plan it", intent: "plan" } as Block;
  const steer = { id: "m3", role: "user", text: "and this", continuationOf: "m2" } as Block;
  for (const source of [
    chat({}, { blocks: [] }),
    chat({}, { blocks: [ownerCommand, planTurn] }),
    chat({}, { blocks: [ownerCommand, planTurn, steer] }),
    chat({ managedBy: { assistant: true } }),
  ])
    expect(await operatorCovers(message, source, target)).toBe(false);
  expect(target).not.toHaveBeenCalled();
});
