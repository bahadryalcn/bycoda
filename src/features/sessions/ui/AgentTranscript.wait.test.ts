// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ToolCall } from "./AgentTranscriptActivity";
import { newSession, type Block } from "../model/session";
import { resetSessionsStore } from "../model/sessionsStore";
import { DELEGATION_PARENT_KEY } from "../../../shared/model/host-contracts/delegation";
import { DelegatedRunOwner } from "./SubagentCards";

it("shows the wait count and limit before exposing the exact request", async () => {
  const detail =
    "mcp__bycoda-conversation__conversation_tools_call: " +
    JSON.stringify({
      id: "conversation:agents.wait",
      input: { runIds: ["first", "second", "third"], timeoutSeconds: 900 },
    });
  const block: Block = {
    id: "wait",
    role: "tool",
    text: "Wait for a subagent",
    tool: {
      kind: "other",
      status: "pending",
      detail,
      preview: { kind: "other", title: "bycoda-conversation:conversation_agents_wait" },
    },
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const expand = async (index: number) =>
    act(async () => {
      const details = container.querySelectorAll("details")[index];
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
  try {
    await act(async () => root.render(createElement(ToolCall, { block })));
    expect(container.textContent).toContain("3 subagents");
    expect(container.querySelector("[data-avatar-stack]")).toBeNull();
    const child = (runId: string, harness: "claude" | "codex", parentSessionId = "parent") => ({
      ...newSession(harness, "/repo", harness + ":model"),
      busy: true,
      modelSettings: {
        [DELEGATION_PARENT_KEY]: JSON.stringify({
          parentSessionId,
          runId,
          kind: "subagent",
          model: harness + ":model",
          startedAt: 1,
        }),
      },
    });
    resetSessionsStore([
      child("second", "claude"),
      child("first", "codex"),
      child("third", "codex", "another"),
    ]);
    await act(async () =>
      root.render(
        createElement(
          DelegatedRunOwner.Provider,
          { value: "parent" },
          createElement(ToolCall, { block }),
        ),
      ),
    );
    expect(
      Array.from(container.querySelectorAll("[data-avatar-stack-item]"), (item) =>
        item.getAttribute("data-subagent-provider"),
      ),
    ).toEqual(["codex", "claude", null]);
    await expand(0);
    expect(container.textContent).toContain("15 min");
    expect(container.textContent).not.toContain("first");
    await expand(1);
    expect(container.textContent).toContain("first");
  } finally {
    await act(async () => root.unmount());
    resetSessionsStore([]);
    vi.unstubAllGlobals();
  }
});
