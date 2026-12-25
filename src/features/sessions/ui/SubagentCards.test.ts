// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  CREW_MEMBER_KEY,
  DELEGATION_PARENT_KEY,
} from "../../../shared/model/host-contracts/delegation";
import { delegatedCardBlock } from "../model/delegatedCards";
import { newSession, type Block, type Session } from "../model/session";
import { DelegatedRunOwner, SubagentRow, SubagentStack } from "./SubagentCards";
import {
  TranscriptVirtualization,
  TranscriptVirtualizationContext,
} from "./transcriptVirtualization";

const fake = vi.hoisted(() => ({
  open: vi.fn(),
  stop: vi.fn(() => Promise.resolve()),
  retry: vi.fn(() => Promise.resolve()),
  received: false,
  child: undefined as unknown,
  sessions: [] as unknown[],
}));

vi.mock("../model/sessionsStore", async (original) => ({
  ...(await original<typeof import("../model/sessionsStore")>()),
  useSession: () => fake.child,
  // A row asks whether its result arrived (a flag); the group asks which children wait.
  useSessionsSelector: (select: (sessions: unknown[]) => unknown) => {
    const selected = select(fake.sessions);
    return typeof selected === "boolean" ? fake.received : selected;
  },
}));
vi.mock("./delegatedFocus", () => ({
  requestViewDelegated: fake.open,
  stopDelegated: fake.stop,
  retryDelegated: fake.retry,
}));

let container: HTMLDivElement;
let root: Root;

function child(busy: boolean): Session {
  return {
    ...newSession("codex", "/repo", "codex:gpt-a"),
    id: "child-1",
    title: "Review the parser",
    busy,
    modelSettings: {
      [DELEGATION_PARENT_KEY]: JSON.stringify({
        parentSessionId: "parent-1",
        runId: "ask_1",
        kind: "subagent",
        model: "codex:gpt-a",
        startedAt: 1,
      }),
      [CREW_MEMBER_KEY]: JSON.stringify({ id: "m1", name: "Reviewer", handle: "reviewer" }),
    },
  };
}

function render(session: Session) {
  fake.child = session;
  act(() => {
    root.render(
      createElement(
        DelegatedRunOwner.Provider,
        { value: "parent-1" },
        createElement(SubagentRow, { block: delegatedCardBlock(session) }),
      ),
    );
  });
}

beforeEach(() => {
  fake.open.mockClear();
  fake.stop.mockClear();
  fake.retry.mockClear();
  fake.received = false;
  fake.sessions = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("shows the member's identity, task and status, and opens the child", () => {
  render(child(true));
  const text = container.textContent ?? "";
  expect(text).toContain("Reviewer");
  expect(text).toContain("@reviewer");
  expect(text).toContain("Review the parser");
  const open = container.querySelector<HTMLButtonElement>('button[aria-label^="Open Reviewer"]');
  // The logo stands for the provider on screen; assistive tech hears its name.
  expect(open?.getAttribute("aria-description")).toBe("Running, Codex");
  expect(text).not.toContain("Codex");
  act(() => open?.click());
  expect(fake.open).toHaveBeenCalledWith("parent-1", "child-1");
});

it("opens a run from a click on its row before it reports any step", () => {
  render(child(true));
  const row = container.querySelector<HTMLButtonElement>("button[data-subagent-open]");
  expect(row?.textContent).toContain("Reviewer");
  act(() => row?.click());
  expect(fake.open).toHaveBeenCalledWith("parent-1", "child-1");
});

it("marks an advisor run as the advisor", () => {
  const advisor = child(false);
  advisor.modelSettings = {
    [DELEGATION_PARENT_KEY]: JSON.stringify({
      parentSessionId: "parent-1",
      runId: "ask_2",
      kind: "advisor",
      model: "codex:gpt-a",
      startedAt: 1,
    }),
  };
  render(advisor);
  expect(container.querySelector("[data-subagent-advisor]")?.textContent).toBe("Advisor");
  render(child(false));
  expect(container.querySelector("[data-subagent-advisor]")).toBeNull();
});

it("shows an advisor run beside the cards as one advisor step that opens its own panel", () => {
  const advisor = child(true);
  advisor.modelSettings = {
    [DELEGATION_PARENT_KEY]: JSON.stringify({
      parentSessionId: "parent-1",
      runId: "ask_3",
      kind: "advisor",
      model: "codex:gpt-a",
      startedAt: 1,
    }),
  };
  fake.child = advisor;
  const block = delegatedCardBlock(advisor);
  expect(block.agentRun?.role).toBe("advisor");
  act(() => {
    root.render(
      createElement(
        DelegatedRunOwner.Provider,
        { value: "parent-1" },
        createElement(SubagentStack, { blocks: [block], embedded: true }),
      ),
    );
  });
  expect(container.querySelector("[data-subagent-card]")).toBeNull();
  expect(container.querySelector("[data-subagent-list]")).toBeNull();
  const row = container.querySelector('[data-advisor-row][data-advisor-state="running"]')!;
  expect(row.textContent).toContain("Consulting");
  // Still a running child: its Stop stays on the row and never opens it.
  act(() => row.querySelector<HTMLButtonElement>('button[aria-label^="Stop "]')!.click());
  expect(fake.stop).toHaveBeenCalledWith("parent-1", "child-1");
  expect(fake.open).not.toHaveBeenCalled();
  act(() => row.querySelector<HTMLButtonElement>("[data-advisor-open]")!.click());
  expect(fake.open).toHaveBeenCalledWith("parent-1", "child-1");
});

it("stops a running member and offers no Stop once it is done", () => {
  render(child(true));
  const stop = container.querySelector<HTMLButtonElement>('button[aria-label="Stop Reviewer"]');
  act(() => stop?.click());
  expect(fake.stop).toHaveBeenCalledWith("parent-1", "child-1");
  render(child(false));
  expect(container.querySelector('button[aria-label^="Stop"]')).toBeNull();
  const open = container.querySelector('button[aria-label^="Open Reviewer"]');
  expect(open?.getAttribute("aria-description")).toBe("Done, Codex");
});

it("shows a failed child's error with a Retry that sends the same task, and marks a received result", () => {
  const failed = {
    ...child(false),
    blocks: [
      { id: "u", role: "user", text: "Review", startedAt: 1 },
      { id: "e", role: "system", notice: "error", text: "Provider rejected the request" },
    ],
  } as Session;
  fake.received = true;
  render(failed);
  expect(container.textContent).toContain("Provider rejected the request");
  expect(container.querySelector("[data-delegation-result-received]")).not.toBeNull();
  act(() => container.querySelector<HTMLButtonElement>("[data-subagent-retry]")?.click());
  expect(fake.retry).toHaveBeenCalledWith("parent-1", "child-1");
  render(child(false));
  expect(container.querySelector("[data-subagent-retry]")).toBeNull();
});

function nativeRun(id: string, status: string): Block {
  return {
    id,
    role: "tool",
    text: `Task ${id}`,
    tool: { callId: id, kind: "agent", title: `Task ${id}`, status },
    agentRun: {
      name: `Task ${id}`,
      steps: [],
      startedAt: 1,
      endedAt: status === "completed" ? 2 : undefined,
    },
  } as Block;
}

function renderStack(statuses: string[]) {
  act(() => {
    root.render(
      createElement(SubagentStack, {
        blocks: statuses.map((status, index) => nativeRun(`r${index}`, status)),
        live: true,
      }),
    );
  });
}

const summaryLine = () =>
  container.querySelector<HTMLElement>("[data-subagent-summary] > summary")!;
const summaryState = () =>
  container.querySelector("[data-subagent-summary]")!.getAttribute("data-subagent-summary");

function openGroup() {
  if (summaryLine().getAttribute("aria-expanded") !== "true") act(() => summaryLine().click());
}

it("shows both running agents by default and respects a manual collapse across updates", () => {
  renderStack(["in_progress", "in_progress"]);
  expect(summaryLine().getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(2);
  act(() => summaryLine().click());
  renderStack(["completed", "in_progress"]);
  expect(summaryLine().getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("[data-subagent-card]")).toBeNull();
});

it("keeps only the runs that need the reader visible after collapse", () => {
  renderStack(["in_progress", "completed", "failed"]);
  act(() => summaryLine().click());
  expect(summaryLine().getAttribute("aria-expanded")).toBe("false");
  expect(summaryState()).toBe("failed");
  expect(summaryLine().textContent).toContain("3 subagents");
  expect(summaryLine().textContent).not.toContain("r2");
  expect(container.querySelector("[data-subagent-card]")?.textContent).toContain("r2");
  expect(summaryLine().textContent).toContain("1 failed");
  expect(summaryLine().textContent).toContain("1/3 done");
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(1);
  openGroup();
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(3);
  // The reader's choice outlives the next streamed update.
  renderStack(["completed", "completed", "completed"]);
  expect(summaryLine().getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(3);
  act(() => summaryLine().click());
  expect(container.querySelector("[data-subagent-card]")).toBeNull();
});

it("does not take a surfaced row away when its state settles", () => {
  renderStack(["failed", "completed"]);
  act(() => summaryLine().click());
  renderStack(["in_progress", "completed"]);
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(1);
});

it("keeps a child that waits for input and a failed stop visible while closed", async () => {
  const waiting = { ...child(true), pendingQuestion: { requestId: 1, questions: [] } };
  fake.child = waiting;
  fake.sessions = [waiting];
  const stack = () =>
    createElement(
      DelegatedRunOwner.Provider,
      { value: "parent-1" },
      createElement(SubagentStack, {
        blocks: [delegatedCardBlock(waiting), nativeRun("r1", "completed")],
        live: true,
      }),
    );
  act(() => root.render(stack()));
  act(() => summaryLine().click());
  expect(summaryLine().querySelector('[data-subagent-provider="codex"]')).not.toBeNull();
  expect(summaryState()).toBe("needsInput");
  expect(summaryLine().textContent).toContain("Needs input");
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(1);

  fake.stop.mockImplementationOnce(() => Promise.reject(new Error("offline")));
  await act(async () => {
    container.querySelector<HTMLButtonElement>('button[aria-label="Stop Reviewer"]')!.click();
  });
  openGroup();
  act(() => summaryLine().click());
  fake.child = child(true);
  fake.sessions = [fake.child];
  act(() => root.render(stack()));
  expect(container.textContent).toContain("Stop failed. Retry");
});

it("opens for a find or jump target inside it and keeps that choice", () => {
  const virtualization = new TranscriptVirtualization("r1");
  virtualization.disclosures.set("subagents:r0", false);
  act(() => {
    root.render(
      createElement(
        TranscriptVirtualizationContext.Provider,
        { value: virtualization },
        createElement(SubagentStack, {
          blocks: [nativeRun("r0", "completed"), nativeRun("r1", "completed")],
        }),
      ),
    );
  });
  expect(summaryLine().getAttribute("aria-expanded")).toBe("true");
  act(() => virtualization.reveal(null));
  expect(summaryLine().getAttribute("aria-expanded")).toBe("true");
  // The choice is kept for a released and remounted row.
  expect(virtualization.disclosures.get("subagents:r0")).toBe(true);
});

it("never reads a finished group with a stopped run as all done", () => {
  renderStack(["completed", "stopped"]);
  expect(summaryState()).toBe("stopped");
  expect(summaryLine().textContent).toContain("1 stopped");
  expect(summaryLine().textContent).toContain("1/2 done");
});

it("lays up to three runs out as cards that open their own panel", () => {
  renderStack(["in_progress", "completed", "failed"]);
  openGroup();
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(3);
  expect(container.querySelector("[data-subagent-list]")).toBeNull();
  // No run has a known total, so no card draws a bar that could read as complete.
  expect(container.querySelector('[role="progressbar"]')).toBeNull();
});

it("opens a card's run from a click anywhere on the card while it has no work to show", () => {
  const opened: string[] = [];
  const listen = (event: Event) => opened.push(String((event as CustomEvent).detail ?? ""));
  window.addEventListener("bycoda:view-subagent", listen);
  renderStack(["in_progress", "completed"]);
  openGroup();
  const actions = container.querySelectorAll<HTMLButtonElement>(
    "button[data-subagent-card-action]",
  );
  expect(actions).toHaveLength(2);
  expect(actions[0].getAttribute("aria-label")).toBe("Open r0 in its own panel");
  act(() => actions[0].click());
  window.removeEventListener("bycoda:view-subagent", listen);
  expect(opened).toEqual(["r0"]);
});

it("lays four runs out as two rows of two cards and six as two rows of three", () => {
  renderStack(["in_progress", "completed", "failed", "completed"]);
  openGroup();
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(4);
  expect(
    container.querySelector("[data-subagent-columns]")?.getAttribute("data-subagent-columns"),
  ).toBe("2");
  renderStack(["completed", "completed", "completed", "completed", "completed", "in_progress"]);
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(6);
  expect(
    container.querySelector("[data-subagent-columns]")?.getAttribute("data-subagent-columns"),
  ).toBe("3");
});

it("lays five runs out as full-width rows under the summary line", () => {
  renderStack(["in_progress", "completed", "failed", "completed", "completed"]);
  openGroup();
  expect(container.querySelectorAll("button[data-subagent-open]")).toHaveLength(5);
  expect(container.querySelector("[data-subagent-card]")).toBeNull();
  expect(container.querySelector("[data-subagent-list]")).not.toBeNull();
  expect(container.textContent).toContain("3/5 done");
  expect(container.textContent).toContain("1 failed");
});

it("shows a lone run as one full-width row without a summary line", () => {
  renderStack(["in_progress"]);
  expect(container.querySelector("[data-subagent-summary]")).toBeNull();
  expect(container.querySelector("[data-subagent-card]")).toBeNull();
  expect(container.querySelector("[data-subagent-list]")).not.toBeNull();
  expect(container.textContent).not.toContain("done");
});

function unstarted(id: string, reason: string, name = "Subagent"): Block {
  return {
    id,
    role: "tool",
    text: name,
    tool: { kind: "subagent", title: name, status: "failed", detail: reason },
    agentRun: { name, steps: [], unstarted: true },
  };
}

it("shows asks that never started grouped by reason with expandable task details, not as cards", () => {
  const reason = "Choose an available worktree of this project";
  act(() => {
    root.render(
      createElement(SubagentStack, {
        blocks: [unstarted("a", reason), unstarted("b", reason), unstarted("c", reason, "Advisor")],
      }),
    );
  });
  expect(container.querySelector("[data-subagent-card]")).toBeNull();
  expect(container.querySelector('[role="progressbar"]')).toBeNull();
  const lines = container.querySelectorAll("[data-subagent-start-failure]");
  expect(lines).toHaveLength(1);
  expect(lines[0].textContent).toBe(`3 subagents could not start: ${reason}`);
  expect(container.textContent).not.toContain("Details");
  const group = container.querySelector<HTMLDetailsElement>("[data-subagent-start-failure-group]");
  expect(group).not.toBeNull();
  expect(group?.open).toBe(false);
  act(() => {
    group?.querySelector("summary")?.click();
  });
  const items = Array.from(container.querySelectorAll("[data-subagent-start-failure-item]")).map(
    (node) => node.textContent,
  );
  expect(items).toEqual(["Subagent", "Subagent", "Advisor"]);
});

it("shows a running card with a readable Running label and primary title contrast", () => {
  renderStack(["in_progress", "completed"]);
  openGroup();
  const cards = container.querySelectorAll("[data-subagent-card]");
  expect(cards).toHaveLength(2);
  expect(cards[0].textContent).toContain("Running");
  expect(cards[0].querySelector('[data-tone="primary"]')?.textContent).toContain("r0");
  expect(cards[1].querySelector('[data-tone="secondary"]')?.textContent).toContain("r1");
});

it("keeps started runs as cards beside a line for the asks that never started", () => {
  act(() => {
    root.render(
      createElement(SubagentStack, {
        blocks: [
          nativeRun("r0", "completed"),
          unstarted("x", "Limit reached", "Advisor"),
          nativeRun("r1", "in_progress"),
        ],
        live: true,
      }),
    );
  });
  openGroup();
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(2);
  expect(container.querySelector("[data-subagent-start-failure]")?.textContent).toBe(
    "Advisor could not start: Limit reached",
  );
});

it("folds only earlier failures for the same delegated task into history", () => {
  const run = nativeRun("r1", "in_progress");
  run.id = "delegated:child";
  act(() => {
    root.render(
      createElement(SubagentStack, {
        blocks: [
          unstarted("a", "missing model", "Task r1"),
          unstarted("b", "other", "Task r2"),
          run,
          unstarted("c", "later", "Task r1"),
        ],
      }),
    );
  });
  const history = container.querySelector<HTMLDetailsElement>("[data-subagent-start-history]");
  expect(history?.open).toBe(false);
  expect(history?.textContent).toContain("missing model");
  expect(history?.textContent).not.toMatch(/other|later/);
  expect(container.querySelectorAll("[data-subagent-start-failure]")).toHaveLength(2);
});

it("shows a lone ask that never started as its line", () => {
  act(() => {
    root.render(createElement(SubagentRow, { block: unstarted("a", "Model unavailable") }));
  });
  expect(container.querySelector("[data-subagent-start-failure]")?.textContent).toBe(
    "Subagent could not start: Model unavailable",
  );
  expect(container.querySelector("[data-subagent-open]")).toBeNull();
});

it("shows a failed card's short reason on the card once, without a Details popover or Failure section", () => {
  act(() => {
    root.render(
      createElement(SubagentStack, {
        blocks: [
          nativeRun("a", "completed"),
          {
            ...nativeRun("b", "failed"),
            tool: { callId: "b", kind: "agent", title: "Task b", status: "failed", detail: "Boom" },
          } as Block,
        ],
      }),
    );
  });
  openGroup();
  const reasons = container.querySelectorAll("[data-subagent-reason]");
  expect(reasons[1].textContent).toBe("Boom");
  expect(container.textContent).not.toContain("Details");
  expect(container.textContent).not.toContain("Failure");
  expect(container.querySelector("[data-subagent-trail]")).toBeNull();
});

it("never expands a trail inline inside the chat; clicking any card or row with steps opens its tab or sheet", () => {
  const withSteps = (id: string, status: string, detail?: string): Block =>
    ({
      ...nativeRun(id, status),
      tool: { callId: id, kind: "agent", title: `Task ${id}`, status, detail },
      agentRun: {
        name: `Task ${id}`,
        steps: [{ id: `${id}-s`, kind: "message", text: `Notes of ${id}` }],
        startedAt: 1,
      },
    }) as Block;
  const opened: string[] = [];
  const listen = (event: Event) => opened.push(String((event as CustomEvent).detail ?? ""));
  window.addEventListener("bycoda:view-subagent", listen);
  act(() => {
    root.render(
      createElement(SubagentStack, {
        blocks: [withSteps("a", "completed"), withSteps("b", "failed", "Provider fell over")],
        live: false,
      }),
    );
  });
  expect(container.textContent).toContain("Provider fell over");
  openGroup();
  expect(container.querySelector("[data-subagent-trail]")).toBeNull();
  const cards = container.querySelectorAll<HTMLButtonElement>("button[data-subagent-card-action]");
  expect(cards).toHaveLength(2);
  act(() => cards[0].click());
  act(() => cards[1].click());
  expect(container.querySelector("[data-subagent-trail]")).toBeNull();
  expect(opened).toEqual(["a", "b"]);

  // Single row with steps also opens directly without expanding inline.
  act(() => {
    root.render(
      createElement(SubagentStack, { blocks: [withSteps("c", "completed")], live: false }),
    );
  });
  expect(container.querySelector("[data-subagent-trail]")).toBeNull();
  const row = container.querySelector<HTMLButtonElement>("button[data-subagent-open]");
  expect(row).not.toBeNull();
  act(() => row!.click());
  window.removeEventListener("bycoda:view-subagent", listen);
  expect(opened).toEqual(["a", "b", "c"]);
});
