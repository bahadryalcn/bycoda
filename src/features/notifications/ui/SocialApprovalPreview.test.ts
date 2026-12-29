// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { socialApprovalLabel, socialApprovalFact } from "../model/socialApprovalLabels";
import { socialApproval } from "../model/socialApprovalDetails";
import { ManagementApprovalPreview, managementApprovalTitle } from "./ManagementApprovalPreview";

it("translates Host labels and filter choices while leaving owner text untouched", () => {
  const translate = (key: string) => "[" + key + "]";
  expect(socialApprovalLabel(translate, "Send messages")).toBe("[Send messages]");
  expect(socialApprovalLabel(translate, "New Host label")).toBe("New Host label");
  expect(socialApprovalFact(translate, { label: "Stages", value: "new, opted out" })).toBe(
    "[New], [Opted out]",
  );
  expect(socialApprovalFact(translate, { label: "Sources", value: "dm, import" })).toBe(
    "[Direct message], [Imported]",
  );
  expect(
    socialApprovalFact(translate, {
      label: "Source",
      value: "Likes on your posts",
      translate: true,
    }),
  ).toBe("[Likes on your posts]");
  expect(socialApprovalFact(translate, { label: "List", value: "Send messages" })).toBe(
    "Send messages",
  );
  expect(socialApprovalFact(translate, { label: "Tags", value: "new, opted out" })).toBe(
    "new, opted out",
  );
});

function review() {
  const step = {
    account: "Workshop · X",
    channel: "dm",
    delayHours: 0,
    level: "autonomous",
    personalize: true,
  };
  const summary = {
    version: 1,
    action: "sequences.start",
    title: "Start a message series",
    facts: [{ label: "Recipients", value: "51" }],
    people: [
      { label: "Continuing", count: 3, names: ["A", "B", "C"] },
      { label: "Joining", count: 48, names: Array.from({ length: 10 }, (_, i) => "Person " + i) },
    ],
    access: [{ account: "Workshop · X", project: "Ceramics", permissions: ["Send messages"] }],
    messages: [step, { ...step, delayHours: 24, level: "approve", personalize: false }],
    timing: [
      { step: 1, people: 48, delayHours: 0 },
      { step: 2, people: 3, earliestAt: Date.UTC(2026, 10, 7, 12) },
    ],
  };
  const operation = {
    action: summary.action,
    input: {
      sequenceId: "hidden-series-id",
      access: [{ projectId: "internal-project", accountId: "internal-account", add: ["message"] }],
    },
    current: {
      summary,
      enrollments: {
        active: 3,
        added: 48,
        suppressed: 0,
        scheduled: structuredClone(summary.timing),
      },
      sequence: {
        steps: [
          { template: "A".repeat(3000) + " complete", variants: [{ text: "Alternative text" }] },
          { template: "Thanks for joining." },
        ],
      },
    },
  };
  return {
    action: "social.manage",
    project: { kind: "application" as const },
    input: { "Agent’s reason": "The agent's explanation", operations: [operation] },
  };
}
it("shows complete messages and permission scope before the agent's reason", async () => {
  const details = review();
  expect(managementApprovalTitle(details)).toBe("Start a message series");
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(createElement(ManagementApprovalPreview, { details, message: "Exact JSON" })),
    );
    const text = element.textContent!;
    for (const value of [
      "51",
      "and 38 more",
      "Ceramics",
      "Workshop · X",
      "A".repeat(3000) + " complete",
      "Alternative text",
      "Thanks for joining.",
      "24 hours",
      "AI may rewrite",
      "Can be sent without asking",
      "Waits for your approval",
      "3 people waiting",
      "Nov 7, 2026",
      "Agent’s reason",
    ])
      expect(text).toContain(value);
    expect(text.indexOf("Thanks for joining.")).toBeLessThan(
      text.indexOf("The agent's explanation"),
    );
    expect(text).not.toContain("hidden-series-id");
    expect(element.querySelector("details[open]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
it("keeps the warning and exact operation on an older Host", async () => {
  const details = review();
  Reflect.deleteProperty(details.input.operations[0].current, "summary");
  const notice =
    "This runs the listed Social operations as you, in order. They can let AI publish or reply without asking again, change which projects use an account, publish content, or delete data. Check every account, permission and text above.";
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        createElement(ManagementApprovalPreview, {
          details: { ...details, notice },
          message: "Exact JSON",
        }),
      ),
    );
    expect(element.textContent).toContain(notice);
    expect(element.textContent).toContain("Operations");
    expect(element.textContent).toContain("hidden-series-id");
    expect(element.textContent).toContain("Exact request text");
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps the original preview for a partial summary, older Host or unknown batch operation", () => {
  for (const kind of [
    "missing",
    "short",
    "unknown",
    "access",
    "people",
    "timing",
    "oversize",
    "recipients",
    "schedule",
  ]) {
    const details = review();
    const operation = details.input.operations[0];
    const { summary } = operation.current;
    if (kind === "people") summary.people = [];
    if (kind === "timing") summary.timing = [];
    if (kind === "oversize") summary.facts.push({ label: "Project", value: "界".repeat(12000) });
    if (kind === "recipients") summary.facts[0].value = "49";
    if (kind === "schedule") summary.timing[0].people++;
    if (kind === "missing") Reflect.deleteProperty(operation.current, "summary");
    if (kind === "short") operation.current.summary.messages.pop();
    if (kind === "access") operation.current.summary.access.pop();
    if (kind === "unknown")
      details.input.operations.push({ ...operation, action: "accounts.changeAccess" });
    expect(socialApproval(details)).toBeUndefined();
    expect(managementApprovalTitle(details)).toBe("Application operation");
  }
});
