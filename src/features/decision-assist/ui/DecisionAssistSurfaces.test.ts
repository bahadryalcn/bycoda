// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityDock } from "../../sessions/ui/ActivityDock";
import { ContextMeter } from "../../sessions/ui/ContextMeter";
import { McpServerPicker } from "../../sessions/ui/McpServerPicker";
import { ModelPanel } from "../../sessions/ui/ModelPanel";
import { ErrorAssistContext, SessionErrorNotice } from "../../sessions/ui/SessionErrorNotice";
import { RetryFailedTurn } from "../../sessions/ui/RetryFailedTurn";
import { TaskDetail } from "../../tasks/ui/TaskDetail";
import type { BoardTask } from "../../tasks/model/taskClient";
import type { Session } from "../../sessions/model/session";
import {
  invalidateDecisionAssistAvailability,
  seedDecisionAssistAvailabilityForTest,
} from "../model/decisionAssistAvailability";

const rpcMocks = vi.hoisted(() => ({
  localHostRequest: vi.fn(),
  remoteRequest: vi.fn(),
}));

vi.mock("../../connections/public/localHost", () => ({
  localHostRequest: rpcMocks.localHostRequest,
}));

vi.mock("../../connections/public/connections", () => ({
  remoteMachineFor: vi.fn(),
  remoteRequest: rpcMocks.remoteRequest,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  rpcMocks.localHostRequest.mockReset();
  rpcMocks.remoteRequest.mockReset();
  seedDecisionAssistAvailabilityForTest({}, true);
  seedDecisionAssistAvailabilityForTest({ machineId: "m-1" }, true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  invalidateDecisionAssistAvailability();
  host.remove();
  vi.unstubAllGlobals();
});

function findButton(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

async function runDecisionFlow(triggerSelector: string, choice: string, useRemote = false) {
  const spy = useRemote ? rpcMocks.remoteRequest : rpcMocks.localHostRequest;
  const decisionCalls = () =>
    spy.mock.calls.filter((call) => call[1] === "decision.assist" || call[0] === "decision.assist");
  spy.mockImplementation(async (...args: unknown[]) => {
    if (args[0] === "decision.assist" || args[1] === "decision.assist") {
      return {
        choice,
        confidence: 0.92,
        status: "ok",
      };
    }
    return undefined;
  });
  const trigger = document.querySelector<HTMLButtonElement>(triggerSelector)!;
  expect(trigger).not.toBeNull();
  const beforeCalls = decisionCalls().length;
  await act(async () => {
    trigger.click();
  });
  expect(decisionCalls()).toHaveLength(beforeCalls);
  await act(async () => {
    findButton("Send")!.click();
  });
  expect(decisionCalls()).toHaveLength(beforeCalls + 1);
  await act(async () => {
    findButton("Apply")!.click();
  });
}

describe("Decision assist workbench surface integration", () => {
  it("classifies failed turn errors in SessionErrorNotice and retries on explicit Apply", async () => {
    const onSubmit = vi.fn(() => true);
    const session: Session = {
      id: "s-err",
      title: "Err",
      cwd: "G:/Projects/demo",
      harness: "claude",
      model: "claude:sonnet-4.6",
      modelSettings: {},
      runtimeMode: "supervised",
      blocks: [
        { id: "u1", role: "user", text: "Run build", startedAt: 1000 },
        {
          id: "e1",
          role: "system",
          notice: "error",
          text: "HTTP 503 Bearer secret_leak_99999999 temporary failure",
        },
      ],
    };

    await act(async () => {
      root.render(
        createElement(
          ErrorAssistContext.Provider,
          { value: { cwd: session.cwd, harness: session.harness, model: session.model } },
          createElement(RetryFailedTurn, { session, onSubmit }),
          createElement(SessionErrorNotice, { text: session.blocks[1].text, errorId: "e1" }),
        ),
      );
    });

    await runDecisionFlow('[data-decision-assist-trigger="error"]', "transient_retry");
    expect(rpcMocks.localHostRequest.mock.calls[0][1].state).not.toContain("secret_leak_99999999");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("reviews repeated agent actions in ActivityDock and stops on explicit Apply", async () => {
    const onStopAll = vi.fn(async () => {});
    await act(async () => {
      root.render(
        createElement(ActivityDock, {
          sessionId: "s-loop",
          cwd: "G:/Projects/demo",
          harness: "codex",
          model: "codex:gpt-5",
          busy: true,
          pendingQuestion: false,
          atEnd: true,
          onOpenAgent: vi.fn(),
          onStopAll,
          blocks: [
            { id: "u1", role: "user", text: "Fix it", startedAt: 1000 },
            {
              id: "t1",
              role: "tool",
              text: "Read",
              tool: {
                callId: "c1",
                title: "read_file",
                status: "error",
                preview: { kind: "read", path: "a.ts" },
              },
            },
            {
              id: "t2",
              role: "tool",
              text: "Read",
              tool: {
                callId: "c2",
                title: "read_file",
                status: "error",
                preview: { kind: "read", path: "a.ts" },
              },
            },
          ],
        }),
      );
    });

    await runDecisionFlow('[data-decision-assist-trigger="loop"]', "stop_and_redirect");
    expect(onStopAll).toHaveBeenCalledTimes(1);
  });

  it("suggests new vs existing session from ContextMeter and opens new session on Apply", async () => {
    const onNewSession = vi.fn();
    await act(async () => {
      root.render(
        createElement(ContextMeter, {
          usage: { used: 180000, window: 200000 },
          contextBlocks: [
            { id: "u1", role: "user", text: "Old topic" },
            { id: "a1", role: "assistant", text: "Done" },
          ],
          sessionAssist: {
            cwd: "G:/Projects/demo",
            sessionTitle: "Old topic",
            harness: "claude",
            model: "claude:sonnet-4.6",
            draftText: "Start unrelated task",
            onNewSession,
          },
        }),
      );
    });

    // Open ContextMeter popover first.
    await act(async () => {
      host.querySelector<HTMLButtonElement>("button.context-meter-summary")!.click();
    });
    await runDecisionFlow('[data-decision-assist-trigger="session"]', "start_new");
    expect(onNewSession).toHaveBeenCalledTimes(1);
  });

  it("suggests relevant MCP server in McpServerPicker and inserts it on Apply", async () => {
    const onPick = vi.fn();
    const connections = [
      {
        provider: "claude" as const,
        name: "github",
        scope: "project" as const,
        configPath: ".mcp.json",
        transport: "stdio" as const,
      },
      {
        provider: "claude" as const,
        name: "postgres",
        scope: "user" as const,
        configPath: "~/.claude.json",
        transport: "stdio" as const,
      },
    ];

    await act(async () => {
      root.render(
        createElement(McpServerPicker, {
          connections,
          harness: "claude",
          claudeStatus: new Map(),
          loading: false,
          error: "",
          draftText: "List open pull requests",
          cwd: "G:/Projects/demo",
          onPick,
          onManage: vi.fn(),
          onDismiss: vi.fn(),
        }),
      );
    });

    await runDecisionFlow('[data-decision-assist-trigger="mcp"]', "option_0");
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ name: "github" }));
  });

  it("evaluates task completion evidence in TaskDetail and moves task on Apply", async () => {
    const onMove = vi.fn();
    const task: BoardTask = {
      id: "task-1",
      projectId: "p-1",
      machineId: "m-1",
      machineName: "Local",
      cwd: "G:/Projects/demo",
      title: "Implement decision assist",
      prompt: "Add UI.\n\nAcceptance criteria:\n- Tests pass",
      status: "review",
      harness: "claude",
      model: "claude:sonnet-4.6",
      modelSettings: {},
      runtimeMode: "supervised",
      createdAt: 1000,
      updatedAt: 2000,
      continueUntilDone: false,
      review: true,
      autoMerge: false,
      maxRunMinutes: 0,
      verification: {
        review: { verdict: "pass", note: "All checks green", sessionId: "s-rev" },
        acceptance: {
          checkedAt: 2000,
          sessionId: "s-rev",
          criteria: [
            {
              criterionIndex: 0,
              criterion: "Tests pass",
              verdict: "verified",
              evidence: ["vitest run passed"],
            },
          ],
        },
      },
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(TaskDetail, {
            task,
            now: 3000,
            project: "demo",
            waitingFor: [],
            onClose: vi.fn(),
            onSaveDetails: async () => true,
            busy: false,
            onStart: vi.fn(),
            onDelivery: vi.fn(),
            onPauseMerge: vi.fn(),
            onMove,
            onReviewWorkspace: async () => {},
            onEdit: vi.fn(),
            onDelete: vi.fn(),
            onDecline: vi.fn(),
            openingWorkerSession: false,
            openingReviewSession: false,
            isOpeningSession: () => false,
            onReadNotes: vi.fn(),
            onResolveNote: vi.fn(),
            onOpenReview: vi.fn(),
            onRecheckReview: vi.fn(),
          }),
        ),
      );
    });

    await runDecisionFlow(
      '[data-decision-assist-trigger="completion"]',
      "evidence_sufficient",
      true,
    );
    expect(rpcMocks.remoteRequest).toHaveBeenCalledWith(
      "m-1",
      "decision.assist",
      expect.objectContaining({ kind: "completion" }),
      false,
      true,
    );
    expect(onMove).toHaveBeenCalledWith("done");
  });

  it("suggests a cost-aware model in ModelPanel and picks it on Apply", async () => {
    const onPick = vi.fn();
    const anchorEl = document.createElement("button");
    document.body.append(anchorEl);
    const models = [
      {
        id: "claude:opus-4.6",
        harness: "claude" as const,
        name: "Opus 4.6",
        contextWindow: 200000,
      },
      { id: "claude:haiku-4.5", harness: "claude" as const, name: "Haiku 4.5", free: false },
    ];
    try {
      await act(async () => {
        root.render(
          createElement(ModelPanel, {
            anchor: { current: anchorEl },
            side: "top",
            project: "G:/Projects/demo",
            onDismiss: vi.fn(),
            accountId: "default",
            accountUsage: {
              pending: false,
              limitReason: undefined,
            } as unknown as Parameters<typeof ModelPanel>[0]["accountUsage"],
            accountListOpen: false,
            onAccountListOpen: vi.fn(),
            onSelectAccount: vi.fn(),
            modelAssist: {
              harness: "claude",
              model: "claude:opus-4.6",
              draftText: "Fix typo",
            },
            browser: {
              harnesses: ["claude"],
              tab: "claude",
              models,
              currentId: "claude:opus-4.6",
              active: 0,
              query: "",
              favorites: [],
              searchRef: { current: null },
              onQuery: vi.fn(),
              onSelectTab: vi.fn(),
              onActive: vi.fn(),
              onPick,
              onToggleFavorite: vi.fn(),
            },
          }),
        );
      });

      await runDecisionFlow('[data-decision-assist-trigger="model"]', "option_1");
      expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: "claude:haiku-4.5" }));
    } finally {
      anchorEl.remove();
    }
  });

  it("does not add model assist chrome to settings pickers without modelAssist context and protects against stale model lists", async () => {
    const onPick = vi.fn();
    const anchorEl = document.createElement("button");
    document.body.append(anchorEl);
    const models = [
      { id: "claude:opus-4.6", harness: "claude" as const, name: "Opus 4.6" },
      { id: "claude:haiku-4.5", harness: "claude" as const, name: "Haiku 4.5" },
    ];
    const baseProps = {
      anchor: { current: anchorEl },
      side: "top" as const,
      project: "G:/Projects/demo",
      onDismiss: vi.fn(),
      accountId: "default",
      accountUsage: {
        pending: false,
        limitReason: undefined,
      } as unknown as Parameters<typeof ModelPanel>[0]["accountUsage"],
      accountListOpen: false,
      onAccountListOpen: vi.fn(),
      onSelectAccount: vi.fn(),
      browser: {
        harnesses: ["claude" as const],
        tab: "claude" as const,
        models,
        currentId: "claude:opus-4.6",
        active: 0,
        query: "",
        favorites: [],
        searchRef: { current: null },
        onQuery: vi.fn(),
        onSelectTab: vi.fn(),
        onActive: vi.fn(),
        onPick,
        onToggleFavorite: vi.fn(),
      },
    };
    try {
      // Without modelAssist (e.g., Settings picker), no model-assist trigger is rendered.
      await act(async () => {
        root.render(createElement(ModelPanel, baseProps));
      });
      expect(document.querySelector('[data-decision-assist-trigger="model"]')).toBeNull();

      // With modelAssist, if the catalog changes while the modal is open so the suggested model
      // disappears, Apply is disabled rather than applying a different model at the same index.
      rpcMocks.localHostRequest.mockResolvedValueOnce({
        choice: "option_1",
        confidence: 0.9,
        status: "ok",
      });
      const assistProps = {
        ...baseProps,
        modelAssist: {
          harness: "claude" as const,
          model: "claude:opus-4.6",
          draftText: "Quick fix",
        },
      };
      await act(async () => {
        root.render(createElement(ModelPanel, assistProps));
      });
      await act(async () => {
        document
          .querySelector<HTMLButtonElement>('[data-decision-assist-trigger="model"]')!
          .click();
      });
      await act(async () => {
        findButton("Send")!.click();
      });
      // Replace haiku-4.5 with sonnet-4.6 while result modal is showing.
      await act(async () => {
        root.render(
          createElement(ModelPanel, {
            ...assistProps,
            browser: {
              ...assistProps.browser,
              models: [
                { id: "claude:opus-4.6", harness: "claude" as const, name: "Opus 4.6" },
                { id: "claude:sonnet-4.6", harness: "claude" as const, name: "Sonnet 4.6" },
              ],
            },
          }),
        );
      });
      const applyButton = findButton("Apply")!;
      expect(applyButton.disabled || applyButton.getAttribute("aria-disabled") === "true").toBe(
        true,
      );
      expect(onPick).not.toHaveBeenCalled();
    } finally {
      anchorEl.remove();
    }
  });

  it("blocks illegal task transitions on review tasks and routes follow-up to queued instead of todo", async () => {
    const onMove = vi.fn();
    const onRecheckReview = vi.fn();
    const task: BoardTask = {
      id: "task-rev",
      projectId: "p-1",
      machineId: "m-1",
      machineName: "Local",
      cwd: "G:/Projects/demo",
      title: "Check transitions",
      prompt: JSON.stringify({
        schema: "bycoda.task.v1",
        objective: "Ship",
        deliverables: [],
        acceptance: ["First", "Second"],
        constraints: [],
        verification: [],
      }),
      status: "review",
      harness: "claude",
      model: "claude:sonnet-4.6",
      modelSettings: {},
      runtimeMode: "supervised",
      createdAt: 1000,
      updatedAt: 2000,
      continueUntilDone: false,
      review: true,
      autoMerge: false,
      maxRunMinutes: 0,
      verification: {
        acceptance: {
          checkedAt: 2000,
          sessionId: "s-rev",
          criteria: [
            { criterionIndex: 0, criterion: "First", verdict: "verified", evidence: ["ok"] },
            { criterionIndex: 1, criterion: "Second", verdict: "failed", evidence: ["boom"] },
          ],
        },
      },
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderTask = (currentTask: BoardTask) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(TaskDetail, {
          task: currentTask,
          now: 3000,
          project: "demo",
          waitingFor: [],
          onClose: vi.fn(),
          onSaveDetails: async () => true,
          busy: false,
          onStart: vi.fn(),
          onDelivery: vi.fn(),
          onPauseMerge: vi.fn(),
          onMove,
          onReviewWorkspace: async () => {},
          onEdit: vi.fn(),
          onDelete: vi.fn(),
          onDecline: vi.fn(),
          openingWorkerSession: false,
          openingReviewSession: false,
          isOpeningSession: () => false,
          onReadNotes: vi.fn(),
          onResolveNote: vi.fn(),
          onOpenReview: vi.fn(),
          onRecheckReview,
        }),
      );

    await act(async () => {
      root.render(renderTask(task));
    });

    // Follow-up on a review task moves legally to "queued", never illegal "todo".
    await runDecisionFlow(
      '[data-decision-assist-trigger="completion"]',
      "needs_worker_followup",
      true,
    );
    expect(onMove).toHaveBeenCalledWith("queued");
    // Criteria matched by criterionIndex despite out-of-order report rows.
    const sentState = rpcMocks.remoteRequest.mock.calls.find(
      (call) => call[1] === "decision.assist",
    )![2].state as string;
    expect(sentState).toContain("[verified] First");
    expect(sentState).toContain("[failed] Second");

    // needs_recheck is illegal on a review task -> Apply is disabled and does not fire onRecheckReview.
    rpcMocks.remoteRequest.mockResolvedValueOnce({
      choice: "needs_recheck",
      confidence: 0.88,
      status: "ok",
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-decision-assist-trigger="completion"]')!
        .click();
    });
    await act(async () => {
      findButton("Send")!.click();
    });
    const applyButton = findButton("Apply")!;
    expect(applyButton.disabled || applyButton.getAttribute("aria-disabled") === "true").toBe(true);
    expect(onRecheckReview).not.toHaveBeenCalled();

    // Switching to another task closes the open suggestion dialog immediately.
    await act(async () => {
      root.render(renderTask({ ...task, id: "task-other" }));
    });
    expect(document.querySelector('[data-decision-assist-dialog="completion"]')).toBeNull();
  });

  it("hides ActivityDock loop trigger on healthy multi-file turns and done turns, and closes on session switch", async () => {
    const onStopAll = vi.fn(async () => {});
    const healthyBlocks = [
      { id: "u1", role: "user" as const, text: "Inspect", startedAt: 1000 },
      {
        id: "t1",
        role: "tool" as const,
        text: "Read",
        tool: {
          callId: "c1",
          title: "read_file",
          status: "ok" as const,
          preview: { kind: "read" as const, path: "a.ts" },
        },
      },
      {
        id: "t2",
        role: "tool" as const,
        text: "Read",
        tool: {
          callId: "c2",
          title: "read_file",
          status: "ok" as const,
          preview: { kind: "read" as const, path: "b.ts" },
        },
      },
    ];
    await act(async () => {
      root.render(
        createElement(ActivityDock, {
          sessionId: "s-healthy",
          cwd: "G:/Projects/demo",
          harness: "codex",
          model: "codex:gpt-5",
          busy: true,
          pendingQuestion: false,
          atEnd: true,
          onOpenAgent: vi.fn(),
          onStopAll,
          blocks: healthyBlocks,
        }),
      );
    });
    expect(document.querySelector('[data-decision-assist-trigger="loop"]')).toBeNull();

    // Even with repeated failures, switching sessions closes an open loop modal so the new session cannot be stopped.
    const repeatedBlocks = [
      { id: "u1", role: "user" as const, text: "Fix", startedAt: 1000 },
      {
        id: "t1",
        role: "tool" as const,
        text: "Read",
        tool: {
          callId: "c1",
          title: "read_file",
          status: "error" as const,
          preview: { kind: "read" as const, path: "a.ts" },
        },
      },
      {
        id: "t2",
        role: "tool" as const,
        text: "Read",
        tool: {
          callId: "c2",
          title: "read_file",
          status: "error" as const,
          preview: { kind: "read" as const, path: "a.ts" },
        },
      },
    ];
    await act(async () => {
      root.render(
        createElement(ActivityDock, {
          sessionId: "s-loop-1",
          cwd: "G:/Projects/demo",
          harness: "codex",
          model: "codex:gpt-5",
          busy: true,
          pendingQuestion: false,
          atEnd: true,
          onOpenAgent: vi.fn(),
          onStopAll,
          blocks: repeatedBlocks,
        }),
      );
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="loop"]')!.click();
    });
    expect(document.querySelector('[data-decision-assist-dialog="loop"]')).not.toBeNull();

    await act(async () => {
      root.render(
        createElement(ActivityDock, {
          sessionId: "s-loop-2",
          cwd: "G:/Projects/demo",
          harness: "codex",
          model: "codex:gpt-5",
          busy: true,
          pendingQuestion: false,
          atEnd: true,
          onOpenAgent: vi.fn(),
          onStopAll,
          blocks: repeatedBlocks,
        }),
      );
    });
    expect(document.querySelector('[data-decision-assist-dialog="loop"]')).toBeNull();
  });

  it("disables Apply in SessionErrorNotice when retry is unavailable for an older error", async () => {
    rpcMocks.localHostRequest.mockResolvedValueOnce({
      choice: "transient_retry",
      confidence: 0.9,
      status: "ok",
    });
    await act(async () => {
      root.render(
        createElement(
          ErrorAssistContext.Provider,
          {
            value: {
              sessionId: "s-old",
              cwd: "G:/Projects/demo",
              harness: "claude",
              model: "claude:sonnet-4.6",
            },
          },
          createElement(SessionErrorNotice, {
            text: "HTTP 503 Authorization: Bearer old_secret_token_9999",
            errorId: "e-old",
          }),
        ),
      );
    });

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="error"]')!.click();
    });
    expect(document.body.textContent).toContain(
      "Auth tokens and credentials were redacted from the preview.",
    );
    await act(async () => {
      findButton("Send")!.click();
    });
    const applyButton = findButton("Apply")!;
    expect(applyButton.disabled || applyButton.getAttribute("aria-disabled") === "true").toBe(true);
  });

  it("keeps ContextMeter session assist modal open after closing the popover and blocks compact when busy", async () => {
    const onCompact = vi.fn();
    const onNewSession = vi.fn();
    rpcMocks.localHostRequest.mockResolvedValueOnce({
      choice: "compact_first",
      confidence: 0.9,
      status: "ok",
    });

    const renderMeter = (compactDisabled: boolean, sessionId = "s-1") =>
      createElement(ContextMeter, {
        usage: { used: 180000, window: 200000 },
        contextBlocks: [
          { id: "u1", role: "user", text: "Topic" },
          { id: "a1", role: "assistant", text: "Answer" },
        ],
        onCompact,
        compactDisabled,
        sessionAssist: {
          sessionId,
          cwd: "G:/Projects/demo",
          sessionTitle: "Topic",
          harness: "claude",
          model: "claude:sonnet-4.6",
          onNewSession,
        },
      });

    await act(async () => {
      root.render(renderMeter(false));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>("button.context-meter-summary")!.click();
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-decision-assist-trigger="session"]')!
        .click();
    });
    // Popover closed, but the modal remains mounted at ContextMeter root.
    expect(document.querySelector('[data-decision-assist-dialog="session"]')).not.toBeNull();
    await act(async () => {
      findButton("Send")!.click();
    });
    // Turn becomes busy before user clicks Apply -> compact_first Apply must be disabled.
    await act(async () => {
      root.render(renderMeter(true));
    });
    const applyButton = findButton("Apply")!;
    expect(applyButton.disabled || applyButton.getAttribute("aria-disabled") === "true").toBe(true);
    expect(onCompact).not.toHaveBeenCalled();

    // Switching sessions closes the modal.
    await act(async () => {
      root.render(renderMeter(true, "s-2"));
    });
    expect(document.querySelector('[data-decision-assist-dialog="session"]')).toBeNull();
  });

  it("prevents stale MCP server pick when the suggested server disappears before Apply", async () => {
    const onPick = vi.fn();
    const initialConnections = [
      {
        provider: "claude" as const,
        name: "github",
        scope: "project" as const,
        configPath: ".mcp.json",
        transport: "stdio" as const,
      },
      {
        provider: "claude" as const,
        name: "postgres",
        scope: "user" as const,
        configPath: "~/.claude.json",
        transport: "stdio" as const,
      },
    ];
    rpcMocks.localHostRequest.mockResolvedValueOnce({
      choice: "option_0",
      confidence: 0.92,
      status: "ok",
    });

    const renderPicker = (connections: typeof initialConnections) =>
      createElement(McpServerPicker, {
        connections,
        harness: "claude",
        claudeStatus: new Map(),
        loading: false,
        error: "",
        draftText: "Check PRs",
        cwd: "G:/Projects/demo",
        onPick,
        onManage: vi.fn(),
        onDismiss: vi.fn(),
      });

    await act(async () => {
      root.render(renderPicker(initialConnections));
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="mcp"]')!.click();
    });
    await act(async () => {
      findButton("Send")!.click();
    });

    // Remove "github" before Apply; "postgres" shifts into index 0, but Apply must stay disabled.
    await act(async () => {
      root.render(renderPicker([initialConnections[1]]));
    });
    const applyButton = findButton("Apply")!;
    expect(applyButton.disabled || applyButton.getAttribute("aria-disabled") === "true").toBe(true);
    expect(onPick).not.toHaveBeenCalled();
  });
});
