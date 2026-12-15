// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../shared/i18n/core";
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
    expect(container.textContent).toBe("Running47 steps2 failed");
    expect(container.querySelector("[data-subagent-steps]")?.textContent).not.toContain(",");
    expect(container.querySelector('[data-tone="danger"]')?.textContent).toBe("2 failed");

    await render("in_progress", false);
    check("Interrupted", "warning");
    expect(container.textContent).toBe("Interrupted47 steps2 failed");

    await render("completed", false, 59, 4);
    check("Done", "success");
    expect(container.textContent).toBe("Done59 steps4 failed");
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

it("localizes step counts, failures and elapsed duration in Turkish without a comma between badges", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = getLanguagePreference();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const steps: AgentStep[] = [
    { id: "s1", kind: "tool", text: "Read", status: "completed" },
    { id: "s2", kind: "tool", text: "Edit", status: "completed" },
    { id: "s3", kind: "tool", text: "Bash", status: "failed" },
  ];
  const block: Block = {
    id: "agent-tr",
    role: "tool",
    text: "Worker",
    tool: { kind: "agent", status: "completed" },
    agentRun: { name: "Worker", startedAt: 0, endedAt: 804_000, steps },
  };
  try {
    await setLanguagePreference("tr");
    await act(async () =>
      root.render(createElement(SubagentStateLine, { block, busy: false, steps })),
    );
    const stepsGroup = container.querySelector("[data-subagent-steps]");
    expect(stepsGroup?.textContent).toBe("3 adım1 başarısız oldu");
    expect(stepsGroup?.textContent).not.toContain(",");
    expect(container.textContent).toContain("13 dk 24 sn");
  } finally {
    await act(async () => root.unmount());
    await setLanguagePreference(previous);
    container.remove();
    vi.unstubAllGlobals();
  }
});
