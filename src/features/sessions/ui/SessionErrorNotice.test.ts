// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SessionErrorNotice,
  UsageLimitRecoveryContext,
  usageLimitFailureId,
} from "./SessionErrorNotice";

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
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("explains Fable advisor credit setup without presenting a crash or quota reset", async () => {
  const raw =
    "Claude Code exited unexpectedly (exit code 1):\nFable 5.2 as the advisor bills to usage credits, which need to be set up for your account.";
  await act(async () => root.render(createElement(SessionErrorNotice, { text: raw })));
  expect(host.textContent).toContain("Fable 5.2");
  expect(host.textContent).toContain("/model fable");
  expect(host.textContent).not.toContain("exited unexpectedly");
  expect(
    usageLimitFailureId([{ id: "error", role: "system", notice: "error", text: raw }]),
  ).toBeUndefined();
  await act(async () => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  expect(host.textContent).toContain("exit code 1");
});

it("expands protocol output inline under an accessible native details button", async () => {
  const raw =
    'HTTP 503 {"error":{"message":"Provider temporarily unavailable"},"request_id":"request_42"}';
  await act(async () => root.render(createElement(SessionErrorNotice, { text: raw })));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Provider temporarily unavailable",
  );
  expect(host.textContent).not.toContain("HTTP 503");
  const button = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(button.tagName).toBe("BUTTON");
  expect(button.getAttribute("aria-haspopup")).toBeNull();
  expect(button.getAttribute("aria-label")).toBe("Details: Provider temporarily unavailable");
  button.focus();
  expect(document.activeElement).toBe(button);
  await act(async () => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector('[role="region"] pre')?.textContent).toBe(raw);
});

it("shows a short multi-line plain error directly under the title without a Details toggle", async () => {
  const raw =
    "Claude Code exited unexpectedly (exit code 1):\n" +
    "Usage credits need to be set up for your account. Run /model to review and enable.";
  await act(async () => root.render(createElement(SessionErrorNotice, { text: raw })));
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Claude Code exited unexpectedly (exit code 1)");
  expect(alert.textContent).toContain(
    "Usage credits need to be set up for your account. Run /model to review and enable.",
  );
  expect(host.querySelector("button[aria-expanded]")).toBeNull();
});

it("shows an unknown plain error exactly without generic replacement or hidden detail", async () => {
  const text = "Workspace policy changed. Select a working copy before sending.";
  await act(async () => root.render(createElement(SessionErrorNotice, { text })));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(text);
  expect(host.querySelector("button")).toBeNull();
});

it("shows a 200+ character single-line plain reason whole without a Details toggle", async () => {
  const text =
    "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly), or use an Anthropic API key instead";
  expect(text.length).toBeGreaterThan(200);
  await act(async () => root.render(createElement(SessionErrorNotice, { text })));
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain(text);
  expect(host.querySelector("button[aria-expanded]")).toBeNull();
  expect(
    [...host.querySelectorAll("button")].some((b) => /details/i.test(b.textContent ?? "")),
  ).toBe(false);
});

it("keeps a stack trace behind Details with a clean headline", async () => {
  const raw = "Error: spawn failed\n    at connect (shop.js:1)\n    at run (shop.js:9)";
  await act(async () => root.render(createElement(SessionErrorNotice, { text: raw })));
  expect(host.textContent).toContain("Error: spawn failed");
  expect(host.textContent).not.toContain("at connect");
  await act(async () => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  expect(host.querySelector('[role="region"] pre')?.textContent).toBe(raw);
});

it("keeps long raw diagnostics complete while the summary stays short", async () => {
  const raw = JSON.stringify({
    message: "The selected model is unavailable",
    diagnostic: "Aleksandra Wiśniewska-Kowalczyk / çalışma alanı / الحساب 👩🏽‍💻\n".repeat(80),
  });
  await act(async () => root.render(createElement(SessionErrorNotice, { text: raw })));
  expect(host.textContent).not.toContain("diagnostic");
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(host.querySelector('[role="region"] pre')?.textContent).toBe(raw);
});

it("shows a weekly limit as a quiet warning with everything inline and no Details", async () => {
  const raw = "You've hit your weekly limit · resets 8am (Europe/Istanbul) (HTTP 429)";
  await act(async () => root.render(createElement(SessionErrorNotice, { text: raw })));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  const notice = host.querySelector('[role="status"]')!;
  expect(notice.textContent).toContain("Weekly limit reached");
  expect(notice.textContent).toContain("resets 8am (Europe/Istanbul)");
  expect(notice.textContent).not.toContain("HTTP 429");
  expect(notice.textContent).not.toContain("You've hit your weekly limit");
  expect(host.querySelector("button")).toBeNull();
});

it("keeps a long plain failure out of the transcript while preserving its full text", async () => {
  const raw = "The provider could not complete this turn.\n" + "Diagnostic data ".repeat(60);
  await act(async () => root.render(createElement(SessionErrorNotice, { text: raw })));
  expect(host.textContent).not.toContain(raw);
  expect(host.textContent).toContain("The provider could not complete this turn.");
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(host.querySelector('[role="region"] pre')?.textContent).toBe(raw);
});

it("attaches quota recovery to the matching failure and gives its reset one owner", async () => {
  const text = "You've hit your weekly limit · resets 8am (Europe/Istanbul) (HTTP 429)";
  const onResume = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        UsageLimitRecoveryContext.Provider,
        { value: { errorId: "latest", notice: { limit: { resetsAt: 1 }, onResume } } },
        createElement(SessionErrorNotice, { text, errorId: "previous" }),
        createElement(SessionErrorNotice, { text, errorId: "latest" }),
      ),
    ),
  );

  const notices = host.querySelectorAll('[role="status"]');
  expect(notices).toHaveLength(2);
  expect(notices[0].textContent).toContain("resets 8am");
  expect(notices[0].querySelector("[data-usage-limit]")).toBeNull();
  expect(notices[1].hasAttribute("data-usage-limit")).toBe(true);
  expect(notices[1].textContent).toContain("Weekly limit reached");
  expect(notices[1].textContent).toContain("Limit has reset");
  expect(notices[1].textContent).not.toContain("resets 8am");
  const resume = [...notices[1].querySelectorAll("button")].find(
    (button) => button.textContent === "Resume",
  );
  expect(resume).toBeDefined();
  await act(async () => resume!.click());
  expect(onResume).toHaveBeenCalledTimes(1);
});

it("does not attach a live limit to a failure from an older turn", () => {
  const failure = {
    id: "error",
    role: "system" as const,
    notice: "error" as const,
    text: "Usage limit reached",
  };
  expect(usageLimitFailureId([failure])).toBe("error");
  expect(
    usageLimitFailureId([failure, { id: "user", role: "user", text: "Next turn" }]),
  ).toBeUndefined();
});
