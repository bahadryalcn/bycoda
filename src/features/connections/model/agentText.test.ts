import { expect, it } from "vitest";
import {
  AGENT_TEXT_CAPABILITY,
  agentTextMark,
  agentTextRefusal,
  hasAgentText,
  sendsAgentDraft,
} from "./agentText";
import type { HostCommand } from "./protocol";
import { hostTakesFirstRequest } from "./paneFirstRequest";
import { readPendingEntry } from "./remoteOutboxValidation";

const send: Extract<HostCommand, { type: "send" }> = {
  type: "send",
  commandId: "message",
  sessionId: "chat",
  text: "Check the shop",
};
const create: Extract<HostCommand, { type: "create" }> = {
  type: "create",
  commandId: "create",
  projectId: "shop",
  harness: "codex",
  model: "codex:test",
  runtimeMode: "supervised",
};

it("adds nothing to a message without the mark", () => {
  expect(agentTextMark({ agentText: true })).toEqual({ agentText: true });
  expect(agentTextMark({})).toEqual({});
  expect(agentTextMark(undefined)).toEqual({});
});

it("finds the mark of a message, a draft and a new chat's first message", () => {
  expect(hasAgentText(send)).toBe(false);
  expect(hasAgentText({ ...send, agentText: true })).toBe(true);
  expect(
    hasAgentText({
      type: "draft",
      commandId: "draft",
      sessionId: "chat",
      text: "Check the shop",
      agentText: true,
    }),
  ).toBe(true);
  expect(hasAgentText(create)).toBe(false);
  expect(hasAgentText({ ...create, firstTurn: { ...send, agentText: true } })).toBe(true);
  expect(hasAgentText(undefined)).toBe(false);
});

it("counts a saved draft as an agent's only until the owner edits it", () => {
  const draft = { text: "Check the shop", agentText: true as const };
  expect(sendsAgentDraft(draft, "Check the shop")).toBe(true);
  expect(sendsAgentDraft(draft, "Check the shop twice")).toBe(false);
  expect(sendsAgentDraft({ text: "Check the shop" }, "Check the shop")).toBe(false);
  expect(sendsAgentDraft(undefined, "")).toBe(false);
});

it("refuses an older Host, chat commands and a busy chat", () => {
  const capabilities = [AGENT_TEXT_CAPABILITY];
  expect(agentTextRefusal("Check", { capabilities, busy: false })).toBeUndefined();
  expect(agentTextRefusal("!dir", { capabilities, busy: false })).toBeUndefined();
  expect(agentTextRefusal("Check", { capabilities: [], busy: false })).toContain("Update the Host");
  expect(agentTextRefusal(" /Compact ", { capabilities, busy: false })).toContain("Chat commands");
  expect(agentTextRefusal("/clear", { capabilities, busy: false })).toContain("Chat commands");
  expect(agentTextRefusal("Check", { capabilities, busy: true })).toContain("busy");
});

it("starts a chat with a marked request only on a Host that keeps the mark", () => {
  const capabilities = ["sessions.managedCreation.v1", "sessions.createFirstTurn"];
  const request = { commandId: "request", text: "Check", draft: false, admit: async () => {} };
  expect(hostTakesFirstRequest(capabilities, request)).toBe(true);
  expect(hostTakesFirstRequest(capabilities, { ...request, agentText: true })).toBe(false);
  expect(
    hostTakesFirstRequest([...capabilities, AGENT_TEXT_CAPABILITY], {
      ...request,
      agentText: true,
    }),
  ).toBe(true);
  expect(hostTakesFirstRequest(undefined, request)).toBe(false);
});

it("keeps a saved Orchestrator request, so its result can be looked up", () => {
  const read = (intent: string) =>
    readPendingEntry(JSON.stringify({ command: { ...send, intent } }), send.commandId);
  expect(read("orchestrate")?.command).toEqual({ ...send, intent: "orchestrate" });
  expect(read("unknown")).toBeUndefined();
});

it("keeps the mark of a saved request, and never reads a damaged mark as the owner's text", () => {
  const read = (command: object, followup?: object) =>
    readPendingEntry(
      JSON.stringify({ command, followup }),
      (command as { commandId: string }).commandId,
    );
  const firstTurn = (agentText: unknown) => ({ ...create, firstTurn: { ...send, agentText } });
  for (const type of ["send", "draft"] as const) {
    const marked = { ...send, type, agentText: true };
    expect(read(marked)?.command).toEqual(marked);
    expect(read(create, marked)?.followup).toEqual(marked);
    for (const agentText of [false, "true", 1, null]) {
      expect(read({ ...marked, agentText })).toBeUndefined();
      expect(read(create, { ...marked, agentText })).toBeUndefined();
    }
  }
  expect(read(firstTurn(true))?.command).toMatchObject({ firstTurn: { agentText: true } });
  expect(read(firstTurn(false))).toBeUndefined();
});
