// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withChatCitations, type TerminalCitation } from "../model/chatCitation";
import { ChatCitationList, CitationTokenPill } from "./ChatCitationText";
import { ComposerCitations } from "./ComposerCitations";

const clipboard = vi.hoisted(() => ({ copyText: vi.fn(async () => {}) }));
vi.mock("../../../platform/tauri/clipboard", async (original) => ({
  ...(await original<object>()),
  copyText: clipboard.copyText,
}));

const result: TerminalCitation = {
  version: 1,
  id: "run",
  text: "1 failed\n2 passed",
  comment: "",
  terminal: {
    command: "pnpm test",
    cwd: "/work/shop",
    shell: "bash",
    exitCode: 1,
    truncated: true,
  },
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clipboard.copyText.mockClear();
  vi.unstubAllGlobals();
});

const render = (node: ReactNode) => act(async () => root.render(node));
const opener = () => container.querySelector<HTMLElement>('[aria-haspopup="dialog"]')!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const named = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.getAttribute("aria-label") === name || button.textContent?.trim() === name,
  )!;

/** The labelled facts of the open details, by label. */
const facts = () =>
  Object.fromEntries(
    [...dialog()!.querySelectorAll("dt")].map((term) => [
      term.textContent!,
      term.parentElement!.querySelector("dd")!.textContent,
    ]),
  );

async function expectDetails() {
  expect(dialog()).toBeNull();
  await act(async () => opener().click());
  const text = dialog()!.textContent!;
  for (const part of ["Terminal result", "/work/shop", "bash", "pnpm test", result.text])
    expect(text).toContain(part);
  expect(facts()).toEqual({ "Exit code": "1", Folder: "/work/shop", Shell: "bash" });
  expect(text).toContain("Only the latest terminal output is included.");
  await act(async () => named(dialog()!, "Copy output").click());
  expect(clipboard.copyText).toHaveBeenLastCalledWith(result.text);
  await act(async () => named(dialog()!, "Copy command").click());
  expect(clipboard.copyText).toHaveBeenLastCalledWith("pnpm test");
}

it("shows a draft's result as a block that opens its details, copies and can be removed", async () => {
  const onChange = vi.fn();
  await render(createElement(ComposerCitations, { citations: [result], onChange }));
  expect(container.textContent).toContain("pnpm test");
  expect(container.textContent).toContain("exit 1");
  expect(container.textContent).not.toContain(result.text);
  await act(async () => named(container, "Copy output").click());
  expect(clipboard.copyText).toHaveBeenLastCalledWith(result.text);
  await expectDetails();
  await act(async () => named(container, "Remove terminal result").click());
  expect(onChange).toHaveBeenCalledWith([], 0);
});

it("explains why removing a terminal result is disabled when a caller passes a reason", async () => {
  const reason = "Preparing session checkpoint. Your draft is kept.";
  await render(
    createElement(ComposerCitations, {
      citations: [result],
      disabled: true,
      disabledReason: reason,
      onChange: vi.fn(),
    }),
  );
  const removeBtn = named(container, "Remove terminal result");
  expect(removeBtn.getAttribute("aria-disabled")).toBe("true");
  expect(removeBtn.getAttribute("aria-description")).toBe(reason);
});

it("shows a sent result once: inline where the text names it, otherwise as a block", async () => {
  const list = (text: string) => createElement(ChatCitationList, { citations: [result], text });
  await render(list("Why did [quote1] fail?"));
  expect(opener()).toBeNull();
  await render(list("Why did it fail?"));
  await expectDetails();
  await render(createElement(CitationTokenPill, { token: "[quote1]", citation: result }));
  expect(opener().textContent).toContain("pnpm test");
});

it("shows exit code 0 as a number", async () => {
  const passed = { ...result, terminal: { ...result.terminal, exitCode: 0 } };
  await render(createElement(CitationTokenPill, { token: "[quote1]", citation: passed }));
  await act(async () => opener().click());
  expect(facts()["Exit code"]).toBe("0");
});

it("says so when a run had no output, folder, shell or known exit code", async () => {
  const quiet = {
    ...result,
    text: "",
    terminal: { ...result.terminal, exitCode: null, cwd: "", shell: "" },
  };
  expect(() => withChatCitations("", [quiet])).not.toThrow();
  await render(createElement(ComposerCitations, { citations: [quiet], onChange: () => {} }));
  expect(container.textContent).toContain("unknown exit code");
  expect(named(container, "Copy output")).toBeUndefined();
  await act(async () => opener().click());
  expect(facts()).toEqual({ "Exit code": "Unknown", Folder: "Unknown", Shell: "Unknown" });
  expect(dialog()!.textContent).toContain("No output.");
  expect(named(dialog()!, "Copy output")).toBeUndefined();
  await act(async () => named(dialog()!, "Copy command").click());
  expect(clipboard.copyText).toHaveBeenLastCalledWith("pnpm test");
});
