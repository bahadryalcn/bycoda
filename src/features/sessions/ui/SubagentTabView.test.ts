// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSubagentViewMode } from "../../settings/model/settings";
import { newSession, type Block, type Session } from "../model/session";
import { setSessions } from "../model/sessionsStore";
import { ADD_TO_CHAT_EVENT, type AddToChatRequest } from "../model/quoteDraft";
import { peekTranscriptJump } from "../model/transcriptJump";

vi.mock("../../../app/shell/GlassBackdrop", () => ({ GlassBackdrop: () => null }));
vi.mock("./AgentTranscript", () => ({ ActivityRow: () => null, agentStepBlock: () => null }));

import { SubagentOpenContext } from "./SubagentOpenContext";
import { useSubagentSheet } from "./SubagentSheet";
import { SubagentTabActionsContext, type SubagentTabActions } from "./SubagentTabActionsContext";
import { SubagentTabView } from "./SubagentTabView";

function subagentBlock(
  id: string,
  name: string,
  status: "in_progress" | "completed" = "completed",
): Block {
  return {
    id,
    role: "tool",
    text: name,
    tool: {
      kind: "subagent",
      status,
      ...(status === "completed" ? { detail: `Done with ${name}` } : {}),
    },
    agentRun: {
      name,
      prompt: `Work on ${name}`,
      steps: [{ id: `${id}-m1`, kind: "message", text: `Summary for ${name}` }],
      startedAt: 1_000,
      ...(status === "completed" ? { endedAt: 2_000 } : {}),
    },
  };
}

function parentWith(blocks: Block[], busy = true): Session {
  return {
    ...newSession("claude", "/repo", "claude-sonnet-4-6", "auto"),
    id: "parent-1",
    title: "GitHub Issue Automation",
    busy,
    blocks,
  };
}

let container: HTMLDivElement;
let root: Root;

const defaultActions: SubagentTabActions = {
  onSubmit: vi.fn(),
  onStop: vi.fn(),
  onOpenDiff: vi.fn(),
  onDeleteQueuedMessage: vi.fn(),
  onEditQueuedMessage: vi.fn(),
  onQueuedMessageEditingChange: vi.fn(),
  onSteerQueuedMessage: vi.fn(),
  onResumeQueue: vi.fn(),
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  saveSubagentViewMode("pane");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setSessions([]);
  saveSubagentViewMode("pane");
  vi.unstubAllGlobals();
});

describe("SubagentTabView", () => {
  it("renders the subagent tab cleanly, quotes into chat, jumps to transcript, and collapses blocked relay into a single notice", () => {
    const b1 = subagentBlock("b1", "issue-1521", "completed");
    setSessions([parentWith([b1], false)]);
    const quotes: AddToChatRequest[] = [];
    const onQuote = (event: Event) => quotes.push((event as CustomEvent<AddToChatRequest>).detail);
    window.addEventListener(ADD_TO_CHAT_EVENT, onQuote);

    act(() => {
      root.render(
        createElement(
          SubagentTabActionsContext.Provider,
          { value: defaultActions },
          createElement(SubagentTabView, {
            fileId: "file-1",
            target: {
              parentSessionId: "parent-1",
              blockId: "b1",
              title: "issue-1521",
              harness: "claude",
            },
            cwd: "/repo",
            visible: true,
          }),
        ),
      );
    });

    expect(container.textContent).toContain("issue-1521");
    expect(container.textContent).toContain("Done with issue-1521");
    expect(container.querySelector("[data-subagent-rail]")).toBeNull();
    // Blocked native relay renders a compact notice rather than an unusable textarea or info icon.
    expect(container.querySelector("textarea")).toBeNull();

    const addToChat = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add to chat"]',
    );
    expect(addToChat).not.toBeNull();
    act(() => {
      addToChat!.click();
    });
    expect(quotes).toHaveLength(1);
    expect(quotes[0].text).toContain("Done with issue-1521");

    const showInTranscript = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Show in transcript"]',
    );
    expect(showInTranscript).not.toBeNull();
    act(() => {
      showInTranscript!.click();
    });
    expect(peekTranscriptJump("parent-1")?.blockId).toBe("b1");

    window.removeEventListener(ADD_TO_CHAT_EVENT, onQuote);
  });

  it("shows only the focused subagent without a sibling list rail even when the parent has multiple subagents", () => {
    const blocks = Array.from({ length: 4 }, (_, index) =>
      subagentBlock(`b${index}`, `issue-${1500 + index}`, index < 2 ? "in_progress" : "completed"),
    );
    setSessions([parentWith(blocks, true)]);

    act(() => {
      root.render(
        createElement(
          SubagentOpenContext.Provider,
          { value: { openTab: vi.fn(), switchTab: vi.fn() } },
          createElement(
            SubagentTabActionsContext.Provider,
            { value: defaultActions },
            createElement(SubagentTabView, {
              fileId: "file-1",
              target: { parentSessionId: "parent-1", blockId: "b0", title: "issue-1500" },
              cwd: "/repo",
              visible: true,
            }),
          ),
        ),
      );
    });

    expect(container.textContent).toContain("issue-1500");
    expect(container.querySelector("[data-subagent-rail]")).toBeNull();
    expect(container.querySelector("[data-subagent-sibling]")).toBeNull();
    expect(container.textContent).not.toContain("issue-1501");
  });

  it("shows an empty state when the subagent no longer exists in the session", () => {
    setSessions([parentWith([], false)]);
    act(() => {
      root.render(
        createElement(SubagentTabView, {
          fileId: "file-1",
          target: { parentSessionId: "parent-1", blockId: "gone", title: "Deleted" },
          cwd: "/repo",
          visible: true,
        }),
      );
    });
    expect(container.textContent).toContain("This subagent is no longer in the session.");
  });

  it("arranges status + actions on Row 1 and model + steps on Row 2 when the subagent pane is narrow", () => {
    const running = {
      ...subagentBlock("b-run", "Mobil: oxlint", "in_progress"),
      agentRun: {
        name: "Mobil: oxlint",
        prompt: "Work on Mobil: oxlint",
        steps: [
          { id: "s1", kind: "tool" as const, text: "Read CLAUDE.md", status: "completed" as const },
        ],
        startedAt: 1_000,
      },
    };
    setSessions([parentWith([running], true)]);

    act(() => {
      root.render(
        createElement(
          SubagentTabActionsContext.Provider,
          { value: defaultActions },
          createElement(SubagentTabView, {
            fileId: "file-narrow",
            target: {
              parentSessionId: "parent-1",
              blockId: "b-run",
              title: "Mobil: oxlint",
              harness: "grok",
            },
            cwd: "/repo",
            visible: true,
          }),
        ),
      );
    });

    const header = container.querySelector("header");
    const state = header?.querySelector("[data-subagent-state]");
    expect(state).not.toBeNull();
    expect(state?.querySelector("[data-subagent-header-actions]")).not.toBeNull();
    expect(state?.querySelector("[data-subagent-row-break]")).not.toBeNull();
    expect(state?.querySelector("[data-subagent-steps]")).not.toBeNull();

    const css = readFileSync(resolve(__dirname, "SubagentTabView.module.css"), "utf8");
    expect(css).toMatch(/container-name:\s*pane-header\s+subagent-tab-header/);
    expect(css).toMatch(/@container\s+subagent-tab-header\s*\(inline-size\s*<\s*36rem\)/);
  });
});

describe("useSubagentSheet mode routing", () => {
  it("routes subagents to tab mode by default while keeping background commands in the sheet, and honors sheet mode", () => {
    const agent = subagentBlock("agent-1", "Reviewer", "in_progress");
    const command: Block = {
      id: "cmd-1",
      role: "tool",
      text: "pnpm test",
      tool: { callId: "bg:1", kind: "execute", status: "in_progress", background: true },
    };
    const onOpenTab = vi.fn();
    let api!: ReturnType<typeof useSubagentSheet>;

    function Probe() {
      api = useSubagentSheet([agent, command], true, onOpenTab);
      return null;
    }

    act(() => {
      root.render(createElement(Probe));
    });

    // Default "pane" mode routes subagent to tab, never opens sheet.
    act(() => {
      api.open("agent-1");
    });
    expect(onOpenTab).toHaveBeenCalledWith(agent);
    expect(api.block).toBeUndefined();

    // Background commands always stay in the sheet.
    act(() => {
      api.open("cmd-1");
    });
    expect(api.block?.id).toBe("cmd-1");

    // Switching setting to legacy "sheet" mode opens subagent in the sheet.
    saveSubagentViewMode("sheet");
    act(() => {
      api.open("agent-1");
    });
    expect(api.block?.id).toBe("agent-1");
    expect(onOpenTab).toHaveBeenCalledTimes(1);
  });
});
