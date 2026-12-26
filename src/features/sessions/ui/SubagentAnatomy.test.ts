// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../shared/i18n/core";
import type { AgentStep, Block } from "../model/session";
import { HARNESS_ICONS } from "../../../shared/ui/identity/HarnessIcon";
import { SubagentMarks, SubagentStateLine } from "./SubagentAnatomy";
import { SubagentStopButton } from "./SubagentStopButton";

async function tooltipText(element: Element): Promise<string> {
  await act(async () => {
    element.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 520));
  });
  const text = document.querySelector('[role="tooltip"]')?.textContent ?? "";
  await act(async () => {
    element.dispatchEvent(new Event("pointerout", { bubbles: true }));
  });
  return text;
}

it("names the icon-only stop, then spells out and announces a stop that failed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onStop = vi.fn();
  const render = (failed: boolean) =>
    act(async () =>
      root.render(
        createElement(SubagentStopButton, {
          label: "Stop this subagent",
          stopping: false,
          failed,
          onStop,
        }),
      ),
    );
  try {
    await render(false);
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Stop this subagent");
    expect(button.textContent).toBe("");
    expect(await tooltipText(button)).toBe("Stop this subagent");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("");

    await render(true);
    const retry = container.querySelector("button")!;
    expect(retry.textContent).toContain("Could not stop. Retry");
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Could not stop it. Try again.",
    );
    await act(async () => retry.click());
    expect(onStop).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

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
  const lifecycle = () => container.querySelector("[data-subagent-lifecycle]")!;
  const status = () => container.querySelector("[data-subagent-status]")!.textContent;
  const check = (label: string, tone: string) => {
    expect(lifecycle().textContent).toBe(label);
    expect(lifecycle().getAttribute("data-tone")).toBe(tone);
  };
  try {
    await render("in_progress", true);
    check("Running", "inherit");
    expect(status()).toBe("Running · 47 steps · 2 failed");
    expect(container.querySelector('[data-tone="danger"]')?.textContent).toBe("2 failed");

    await render("in_progress", false);
    check("Interrupted", "warning");
    expect(status()).toBe("Interrupted · 47 steps · 2 failed");

    await render("completed", false, 59, 4);
    check("Done", "inherit");
    expect(status()).toBe("Done · 59 steps · 4 failed");
    expect(container.querySelector('[data-tone="danger"]')?.textContent).toBe("4 failed");

    await render("failed", false);
    check("Failed", "danger");
    expect(status()).toBe("Failed");

    await render("stopped", false);
    check("Stopped by you", "warning");
    expect(status()).toBe("Stopped by you · 47 steps");

    await render("interrupted", false);
    check("Interrupted", "warning");
    expect(status()).toBe("Interrupted");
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
    expect(await tooltipText(container.querySelector("[data-subagent-provider]")!)).toBe(
      "Claude Code (Personal)",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("marks a model run through another provider with its maker's logo and names that provider", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const block: Block = {
    id: "agent-1",
    role: "tool",
    text: "Redesign",
    tool: { kind: "agent", status: "failed" },
    agentRun: { name: "Redesign", model: "antigravity:claude-opus-5-5", steps: [] },
  };
  const logo = () => container.querySelector("img")?.getAttribute("src");
  const account = { accountNumber: 2, accountLabel: "Work" };
  const marks = (model: string) =>
    act(async () =>
      root.render(createElement(SubagentMarks, { harness: "antigravity", model, account })),
    );
  try {
    await act(async () =>
      root.render(
        createElement(SubagentStateLine, {
          block,
          busy: false,
          steps: [],
          harness: "antigravity",
          account,
          model: "Claude Opus 5.5",
          effort: "Medium",
        }),
      ),
    );
    expect(logo()).toBe(HARNESS_ICONS.claude);
    expect(container.querySelector("[data-subagent-model]")?.textContent).toBe(
      "Opus 5.5 Medium · Antigravity (Work)",
    );
    // The number belongs to the Antigravity account, so it never stands on the Claude logo.
    expect(container.querySelector("[data-model-account-number]")).toBeNull();

    await marks("antigravity:claude-opus-5-5");
    expect(logo()).toBe(HARNESS_ICONS.claude);
    expect(container.querySelector("[data-model-account-number]")).toBeNull();

    await marks("antigravity:gemini-4-neon");
    expect(logo()).toBe(HARNESS_ICONS.antigravity);
    expect(container.querySelector("[data-model-account-number]")?.textContent).toBe("2");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("shows only the model and effort, and keeps the provider and account for assistive tech and the tooltip", async () => {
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
          account: { accountNumber: 2, accountLabel: "Work" },
          model: "GPT-6.2-Sol",
          effort: "High",
        }),
      ),
    );
    const identity = container.querySelector("[data-subagent-run-identity]")!;
    const visible = identity.querySelector("[data-subagent-model]")!;
    expect(visible.textContent).toBe("GPT-6.2-Sol High");
    expect(visible.getAttribute("aria-hidden")).toBe("true");
    expect(identity.querySelector(".sr-only")?.textContent).toBe(
      "Codex (Work) · GPT-6.2-Sol · High",
    );
    expect(container.querySelector("[data-model-account-number]")?.textContent).toBe("2");
    expect(container.querySelector("[data-subagent-status]")?.textContent).toBe(
      "Done 1m 24s · 20 steps",
    );
    expect(await tooltipText(identity)).toBe("Codex (Work) · GPT-6.2-Sol · High");

    // A run whose model is unknown is named by its provider, never by an empty line.
    await act(async () =>
      root.render(
        createElement(SubagentStateLine, {
          block: { ...block, agentRun: { ...block.agentRun!, model: undefined } },
          busy: false,
          steps,
          harness: "codex",
        }),
      ),
    );
    expect(container.querySelector("[data-subagent-model]")?.textContent).toBe("Codex");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("localizes step counts, failures and elapsed duration in Turkish", async () => {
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
    const status = container.querySelector("[data-subagent-status]");
    expect(status?.textContent).toContain("13 dk 24 sn · 3 adım · 1 başarısız oldu");
  } finally {
    await act(async () => root.unmount());
    await setLanguagePreference(previous);
    container.remove();
    vi.unstubAllGlobals();
  }
});
