// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, expect, it, vi } from "vitest";
import { HandoffDivider } from "./AgentTranscriptActivity";
import { newSession, type Block } from "../model/session";
import { RetryFailedTurn } from "./RetryFailedTurn";
import alertStyles from "../../../shared/ui/arc/alert/alert.module.css";
import buttonStyles from "../../../shared/ui/Button.module.css";
import arcButtonStyles from "../../../shared/ui/arc/button/button.module.css";

const captures: string[] = [];

vi.mock("../../../shared/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/i18n")>()),
  useT: () => (key: string, values?: Record<string, string>) =>
    key.replace(/\{(\w+)\}/g, (_, name: string) => values?.[name] ?? name),
}));

it.each(["failed", "cancelled"] as const)(
  "shows %s handoff as terminal without claiming a successful continuation",
  (status) => {
    const block: Block = {
      id: "switch",
      role: "handoff",
      text: "",
      handoff: { from: "claude", to: "grok", status, error: "The connection timed out." },
    };
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(createElement(HandoffDivider, { block }));
    // A failed switch is one failure notice (no divider); a cancelled one stays a quiet status row.
    const feedback = node.querySelector(status === "failed" ? '[role="alert"]' : '[role="status"]');
    expect(feedback).not.toBeNull();
    if (status === "failed") {
      expect(node.querySelector('[role="separator"]')).toBeNull();
      expect(node.textContent).not.toContain("Failed");
    } else {
      expect(feedback?.textContent).toContain("Cancelled");
    }
    expect(node.innerHTML).not.toContain("Continued with");
    expect(node.innerHTML).not.toContain("Preparing a handoff");
    const source = { from: "claude" as const, fromModel: "claude:sonnet-4.6", fromSettings: {} };
    const session = {
      ...newSession("grok", "/fixture"),
      pendingSwitch: source,
      blocks: [
        block,
        { id: "request", role: "user" as const, text: "Continue the original parser task." },
        {
          id: "failure",
          role: "system" as const,
          text: "Original provider cleanup unknown",
          notice: "error" as const,
        },
      ],
    };
    // The retry owner renders nothing of its own; the failure notice carries Retry.
    const retry = renderToStaticMarkup(
      createElement(RetryFailedTurn, { session, onSubmit: () => false }),
    );
    expect(retry).toBe("");
    captures.push(`<section data-scenario="${status}">${node.innerHTML}</section>`);
  },
);

it("names the model that continued after a provider switch", () => {
  const render = (model?: Block["turnModel"]) => {
    const block: Block = {
      id: "switch",
      role: "handoff",
      text: "",
      handoff: { from: "codex", to: "claude", status: "ready" },
    };
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(createElement(HandoffDivider, { block, model }));
    return node.querySelector('[role="separator"]')!;
  };
  const named = render({ harness: "claude", id: "claude:opus-5-6", name: "Opus 5.6" });
  expect(named.textContent).toBe("Opus 5.6");
  expect(named.getAttribute("aria-label")).toBe("Continued with Claude Code, Opus 5.6");
  // Older Hosts recorded the bare id.
  expect(render({ harness: "claude", id: "claude:fable-5-2", name: "fable-5-2" }).textContent).toBe(
    "Fable 5.2",
  );
  expect(render().textContent).toBe("Claude Code");
});

afterAll(async () => {
  if (process.env.BYCODA_CAPTURE_PROVIDER_SWITCH !== "1") return;
  const { readFile, writeFile } = await import("node:fs/promises");
  await writeFile(
    "temp/verification/2026-10-31-provider-switch/feedback-markup.html",
    captures.join("\n"),
  );
  const modules = {
    "src/shared/ui/arc/alert/alert.module.css": alertStyles,
    "src/shared/ui/Button.module.css": buttonStyles,
    "src/shared/ui/arc/button/button.module.css": arcButtonStyles,
  };
  const classes: Record<string, Record<string, string>> = {};
  for (const [file, names] of Object.entries(modules)) {
    const css = await readFile(file, "utf8");
    const keys = [
      ...new Set([...css.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)/g)].map((match) => match[1])),
    ];
    classes[file] = Object.fromEntries(keys.map((name) => [name, names[name]]));
  }
  await writeFile(
    "temp/verification/2026-10-31-provider-switch/feedback-module-classes.json",
    JSON.stringify(classes),
  );
});
