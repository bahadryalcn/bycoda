// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setConnectionErrorGate } from "./connectionErrorGate";
import { ErrorNotice, type ErrorNoticeProps } from "./ErrorNotice";

const PAST_DUE =
  "Your Claude subscription payment is past due. Update your payment method at https://claude.ai/settings/billing to keep using Claude Code. Usage stays paused until the outstanding invoice is paid in full by its owners.";
const STACK = "TypeError: x is undefined\n    at Foo (bar.ts:1:1)\n    at run (main.ts:4:2)";

let root: Root;
let host: HTMLDivElement;
const writeText = vi.fn();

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
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setConnectionErrorGate(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = (props: ErrorNoticeProps) =>
  act(async () => root.render(createElement(ErrorNotice, props)));
const buttons = (scope: ParentNode = host) => [...scope.querySelectorAll("button")];
const named = (name: string, scope: ParentNode = host) =>
  buttons(scope).find(
    (button) =>
      button.textContent === name ||
      button.getAttribute("aria-label") === name ||
      button.getAttribute("aria-label")?.startsWith(`${name}:`),
  );

it("inline: shows a short reason as written and a long one behind Details", async () => {
  await render({ variant: "inline", detail: "Port 3000 is already in use" });
  const line = host.querySelector('[data-error-variant="inline"]')!;
  expect(line.getAttribute("role")).toBe("alert");
  expect(line.getAttribute("data-tone")).toBe("danger");
  expect(line.textContent).toBe("Port 3000 is already in use");
  expect(named("Details")).toBeUndefined();

  await render({ variant: "inline", detail: PAST_DUE });
  expect(named("Details")).toBeDefined();
  expect(host.textContent).not.toContain("outstanding invoice");
});

it("banner: reads a 217-character reason in full and hides only diagnostics behind Details", async () => {
  await render({ variant: "banner", title: "Claude is unavailable", detail: PAST_DUE });
  const banner = host.querySelector('[data-error-variant="banner"]')!;
  expect(banner.getAttribute("role")).toBe("alert");
  expect(banner.textContent).toContain("Claude is unavailable");
  expect(banner.textContent).toContain(PAST_DUE);
  expect(named("Details")).toBeUndefined();

  await render({ variant: "banner", title: "Couldn’t run", detail: STACK });
  expect(host.textContent).not.toContain("at Foo");
  expect(named("Details")).toBeDefined();
});

it("banner: renders retry and dismiss and runs them", async () => {
  const onRetry = vi.fn();
  const onDismiss = vi.fn();
  await render({ variant: "banner", title: "Couldn’t save", retry: { onRetry }, onDismiss });
  await act(async () => named("Try again")!.click());
  expect(onRetry).toHaveBeenCalledOnce();
  await act(async () => named("Dismiss")!.click());
  await vi.waitFor(() => expect(onDismiss).toHaveBeenCalledOnce());
});

it("card: shows a lone sentence at reading weight with a quiet Copy and no Details", async () => {
  await render({ variant: "card", detail: PAST_DUE });
  const card = host.querySelector('[data-error-variant="card"]')!;
  expect(card.getAttribute("data-notice-kind")).toBe("error");
  expect(card.querySelector("strong")).toBeNull();
  const body = card.querySelector("p")!;
  expect(body.textContent).toBe(PAST_DUE);
  expect(named("Details")).toBeUndefined();
  const copy = named("Copy message")!;
  expect(copy).toBeDefined();
  await act(async () => copy.click());
  expect(writeText).toHaveBeenCalledWith(PAST_DUE);

  await render({ variant: "card", detail: PAST_DUE, copyable: false });
  expect(named("Copy message")).toBeUndefined();
});

it("card: keeps a title over a technical detail behind Details without Copy", async () => {
  await render({ variant: "card", tone: "warning", title: "Couldn’t run", detail: STACK });
  const card = host.querySelector('[data-error-variant="card"]')!;
  expect(card.getAttribute("data-notice-kind")).toBe("warning");
  expect(card.querySelector("strong")?.textContent).toBe("Couldn’t run");
  expect(named("Details")).toBeDefined();
  expect(named("Details")?.getAttribute("data-tone")).toBe("neutral");
  expect(named("Copy message")).toBeUndefined();
  expect(card.textContent).not.toContain("at Foo");

  await render({
    variant: "card",
    message: "The provider is temporarily unavailable.",
    detail: STACK,
  });
  const prose = host.querySelector('[data-error-variant="card"] p')!;
  const detailsButton = named("Details")!;
  expect(
    prose.compareDocumentPosition(detailsButton) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("card: blocks a second retry while the returned promise is pending", async () => {
  let settle!: () => void;
  const onRetry = vi.fn(() => new Promise<void>((resolve) => (settle = resolve)));
  await render({ variant: "card", title: "Couldn’t load", retry: { onRetry } });
  await act(async () => named("Try again")!.click());
  await act(async () => named("Try again")!.click());
  expect(onRetry).toHaveBeenCalledOnce();
  await act(async () => settle());
  await act(async () => named("Try again")!.click());
  expect(onRetry).toHaveBeenCalledTimes(2);
});

it("card: drops a detail that only repeats the title", async () => {
  await render({ variant: "card", title: "Couldn’t save.", detail: "couldn’t save" });
  expect(host.textContent?.match(/couldn’t save/gi)).toHaveLength(1);
  expect(named("Details")).toBeUndefined();
});

it("state: shows a plain reason directly and offers Show details only for diagnostics", async () => {
  await render({ variant: "state", title: "Panel failed", detail: PAST_DUE });
  expect(host.querySelector("h2")?.textContent).toBe("Panel failed");
  expect(host.textContent).toContain(PAST_DUE);
  expect(named("Show details")).toBeUndefined();

  await render({ variant: "state", title: "Panel failed", detail: STACK });
  expect(host.textContent).not.toContain("at Foo");
  expect(named("Show details")).toBeDefined();
});

it("toast: splits a bare multi-line detail into title and body", async () => {
  const onDismiss = vi.fn();
  await render({
    variant: "toast",
    detail: "Could not start the session:\nThe model is unavailable.",
    onDismiss,
  });
  const card = document.querySelector('[data-toast-tone="danger"]')!;
  expect(card.textContent).toContain("Could not start the session");
  expect(card.textContent).toContain("The model is unavailable.");
  expect(named("Details", card)).toBeUndefined();

  await render({ variant: "toast", title: "Couldn’t run", detail: STACK, onDismiss });
  const next = document.querySelector('[data-toast-tone="danger"]')!;
  expect(next.textContent).not.toContain("at Foo");
  expect(named("Details", next)).toBeDefined();
});

it("renders nothing while the central connection notice explains the failure", async () => {
  setConnectionErrorGate((error) => error === "machine unreachable");
  await render({ variant: "inline", detail: "machine unreachable" });
  expect(host.innerHTML).toBe("");
  await render({ variant: "banner", title: "Could not save", detail: "machine unreachable" });
  expect(host.textContent).toContain("Could not save");
  await render({
    variant: "state",
    title: "App failed",
    detail: "machine unreachable",
    fullScreen: true,
  });
  expect(host.querySelector("h1")?.textContent).toBe("App failed");
});
