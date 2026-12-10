// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AgentStep, Block } from "../model/session";
import { SubagentMarks, SubagentStateLine } from "./SubagentAnatomy";

it("keeps only the latest lifecycle and counters with independent failure tones", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (status: string, busy: boolean, count = 47, failures = 2) => {
    const steps: AgentStep[] = Array.from({ length: count }, (_, index) => ({
      id: `step-${index}`,
      kind: "tool",
      text: "Inspect source",
      status: index < failures ? "failed" : "completed",
    }));
    const block: Block = {
      id: "agent",
      role: "tool",
      text: "Reviewer",
      tool: { kind: "agent", status },
      agentRun: { name: "Reviewer", steps },
    };
    await act(async () => root.render(createElement(SubagentStateLine, { block, busy, steps })));
  };
  const lifecycle = () => container.querySelector("[data-subagent-state] > [data-tone]")!;
  const check = (label: string, tone: string) => {
    expect(lifecycle().textContent).toBe(label);
    expect(lifecycle().getAttribute("data-tone")).toBe(tone);
  };
  try {
    await render("in_progress", true);
    check("Running", "accent");
    expect(container.textContent).toBe("Running47 steps, 2 failed");
    expect(container.querySelector('[data-tone="danger"]')?.textContent).toBe("2 failed");

    await render("in_progress", false);
    check("Interrupted", "warning");
    expect(container.textContent).toBe("Interrupted47 steps, 2 failed");

    await render("completed", false, 59, 4);
    check("Done", "success");
    expect(container.textContent).toBe("Done59 steps, 4 failed");
    expect(container.querySelector('[data-tone="danger"]')?.textContent).toBe("4 failed");

    await render("failed", false);
    check("Failed", "danger");
    expect(container.textContent).toBe("Failed");

    await render("stopped", false);
    check("Stopped by you", "warning");
    expect(container.textContent).toBe("Stopped by you");

    await render("interrupted", false);
    check("Interrupted", "warning");
    expect(container.textContent).not.toContain("Stopped by you");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("marks a run with one provider icon and the account number only when it has one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(SubagentMarks, { harness: "claude" })));
    expect(container.querySelector('[data-subagent-provider="claude"]')).not.toBeNull();
    expect(container.querySelectorAll("img, svg")).toHaveLength(1);
    expect(container.querySelector("[data-model-account-number]")).toBeNull();

    await act(async () =>
      root.render(
        createElement(SubagentMarks, {
          harness: "claude",
          account: { accountNumber: 2, accountLabel: "Personal" },
        }),
      ),
    );
    expect(container.querySelector("[data-model-account-number]")?.textContent).toBe("2");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("renders full provider, optional account, model, effort and step summary without trailing dots", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const steps: AgentStep[] = Array.from({ length: 20 }, (_, index) => ({
    id: `step-${index}`,
    kind: "tool",
    text: "Read",
    status: "completed",
  }));
  const block: Block = {
    id: "agent-1",
    role: "tool",
    text: "Blind review",
    tool: { kind: "agent", status: "completed" },
    agentRun: {
      name: "Blind review",
      model: "codex:gpt-6.2-sol",
      startedAt: 0,
      endedAt: 84_000,
      steps,
    },
  };
  try {
    await act(async () =>
      root.render(
        createElement(SubagentStateLine, {
          block,
          busy: false,
          steps,
          harness: "codex",
          model: "GPT-6.2-Sol",
          effort: "High",
        }),
      ),
    );
    expect(container.querySelector("[data-subagent-run-identity]")?.textContent).toBe(
      "Codex · GPT-6.2-Sol · High",
    );
    expect(container.textContent).toContain("1m 24s");
    expect(container.textContent).toContain("20 steps");
    expect(container.textContent).not.toContain("Default account");

    await act(async () =>
      root.render(
        createElement(SubagentStateLine, {
          block,
          busy: false,
          steps,
          harness: "codex",
          account: { accountNumber: 2, accountLabel: "Work" },
          model: "GPT-6.2-Sol",
          effort: "High",
        }),
      ),
    );
    expect(container.querySelector("[data-subagent-run-identity]")?.textContent).toContain(
      "Codex (Work) · GPT-6.2-Sol · High",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
