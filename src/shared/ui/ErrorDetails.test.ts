// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { ErrorDetails } from "./ErrorDetails";
import { InlineError } from "./InlineError";
import { NoticeCard } from "./NoticeCard";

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
  vi.unstubAllGlobals();
});

const trigger = () => host.querySelector<HTMLButtonElement>("button")!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = (name: string) =>
  [...dialog()!.querySelectorAll("button")].find(
    (entry) => entry.getAttribute("aria-label") === name || entry.textContent === name,
  )!;

it("keeps the raw text out of the layout until Details is opened", async () => {
  await act(async () =>
    root.render(
      createElement(ErrorDetails, {
        title: "Can’t reach Server",
        detail: "ssh: timed out",
      }),
    ),
  );
  expect(host.textContent).toBe("Details");
  expect(trigger().getAttribute("aria-label")).toBe("Details: Can’t reach Server");
  expect(trigger().getAttribute("aria-haspopup")).toBe("dialog");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(dialog()).toBeNull();

  await act(async () => trigger().click());
  expect(dialog()?.getAttribute("aria-label")).toBe("Details: Can’t reach Server");
  expect(dialog()?.querySelector("pre")?.textContent).toBe("ssh: timed out");
  expect(trigger().getAttribute("aria-controls")).toBe(dialog()?.id);

  await act(async () => trigger().click());
  expect(dialog()).toBeNull();
});

it("copies the complete text and confirms it", async () => {
  const detail = `line one\n${"x".repeat(9000)}`;
  await act(async () => root.render(createElement(ErrorDetails, { detail })));
  await act(async () => trigger().click());
  await act(async () => inDialog("Copy details").click());
  expect(writeText).toHaveBeenCalledWith(detail);
  expect(inDialog("Copied")).toBeTruthy();
});

it("falls back to the hardened clipboard path when the WebView refuses the write", async () => {
  writeText.mockRejectedValue(new Error("Clipboard blocked"));
  const execCommand = vi.fn(() => true);
  Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
  try {
    await act(async () => root.render(createElement(ErrorDetails, { detail: "boom" })));
    await act(async () => trigger().click());
    await act(async () => inDialog("Copy details").click());
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(inDialog("Copied")).toBeTruthy();
  } finally {
    Reflect.deleteProperty(document, "execCommand");
  }
});

it("reports a failed copy instead of claiming success", async () => {
  writeText.mockRejectedValue(new Error("Clipboard blocked"));
  await act(async () => root.render(createElement(ErrorDetails, { detail: "boom" })));
  await act(async () => trigger().click());
  await act(async () => inDialog("Copy details").click());
  expect(dialog()?.querySelector('[data-copy-state="failed"]')?.getAttribute("aria-label")).toBe(
    "Copy failed. Try again.",
  );
});

it("lets a recovery action close the popover before it opens another surface", async () => {
  const onEdit = vi.fn();
  await act(async () =>
    root.render(
      createElement(ErrorDetails, {
        detail: "boom",
        actions: (close: () => void) =>
          createElement(
            Button,
            {
              onClick: () => {
                close();
                onEdit();
              },
            },
            "Edit address…",
          ),
      }),
    ),
  );
  await act(async () => trigger().click());
  await act(async () => inDialog("Edit address…").click());
  expect(onEdit).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
});

it("shows a short single-line raw error as written, without a Details link", async () => {
  await act(async () => root.render(createElement(InlineError, { details: "Port in use" })));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Port in use");
  expect(host.querySelector("button")).toBeNull();
});

it("shows only the first line of long raw output and keeps the rest behind Details", async () => {
  const error = `fatal: ${"a".repeat(300)}
hint: second line`;
  await act(async () => root.render(createElement(InlineError, { details: error })));
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).not.toContain("hint: second line");
  expect(alert.textContent!.length).toBeLessThan(140);
  await act(async () => trigger().click());
  expect(dialog()?.querySelector("pre")?.textContent).toBe(error);
});

it("prefers the plain summary and still offers the raw text", async () => {
  await act(async () =>
    root.render(createElement(InlineError, { details: "ECONNRESET" }, "Could not load.")),
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not load. Details");
  await act(async () => trigger().click());
  expect(dialog()?.querySelector("pre")?.textContent).toBe("ECONNRESET");
});

it("keeps the icon-only copy control in the header row beside the title", async () => {
  await act(async () => root.render(createElement(ErrorDetails, { detail: "boom" })));
  await act(async () => trigger().click());
  const copy = inDialog("Copy details")!;
  const header = copy.parentElement!;
  expect(header.textContent).toContain("Technical details");
  expect(header.className).not.toContain("flex-wrap");
  expect(copy.textContent?.trim()).toBe("");
});

it("expands inline underneath inside NoticeCard instead of opening a floating dialog", async () => {
  await act(async () =>
    root.render(
      createElement(NoticeCard, {
        kind: "error",
        title: "Provider failed",
        extra: createElement(ErrorDetails, {
          title: "Provider failed",
          detail: "exit code 1\nfull technical trace",
        }),
      }),
    ),
  );
  const button = trigger();
  expect(button.getAttribute("aria-haspopup")).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector('[role="region"]')).toBeNull();

  await act(async () => button.click());
  expect(dialog()).toBeNull();
  const region = host.querySelector<HTMLElement>('[role="region"]');
  expect(region?.getAttribute("aria-label")).toBe("Details: Provider failed");
  expect(region?.querySelector("pre")?.textContent).toBe("exit code 1\nfull technical trace");
  expect(button.getAttribute("aria-controls")).toBe(region?.id);

  await act(async () => {
    region?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(host.querySelector('[role="region"]')).toBeNull();
  expect(document.activeElement).toBe(button);
});
