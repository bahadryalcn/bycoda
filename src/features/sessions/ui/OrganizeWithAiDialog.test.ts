// @vitest-environment happy-dom
// Keep this as .ts because the project test glob intentionally excludes .test.tsx.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { visibleSessionTestText } from "./sessionUiTestText";
import { OrganizeWithAiDialog } from "./OrganizeWithAiDialog";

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
  vi.unstubAllGlobals();
});

function dialogElement(): HTMLElement {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();
  return dialog!;
}

function findButton(label: string): HTMLButtonElement {
  const result = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => (item.getAttribute("aria-label") ?? visibleSessionTestText(item)) === label,
  );
  expect(result, label).toBeDefined();
  return result!;
}

function findCheckbox(label: string): HTMLInputElement {
  const labels = [...document.querySelectorAll<HTMLLabelElement>("label")];
  const match = labels.find((item) => visibleSessionTestText(item) === label);
  const input = match?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(input, label).toBeTruthy();
  return input!;
}

function buttonDescription(button: HTMLButtonElement): string {
  const inline = button.getAttribute("aria-description");
  if (inline) return inline;
  const describedBy = button.getAttribute("aria-describedby");
  if (!describedBy) return "";
  return describedBy
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .trim();
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("OrganizeWithAiDialog", () => {
  it("renders project scope with warning banner, default checked session options, and submits with empty instructions", () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    act(() =>
      root.render(
        createElement(OrganizeWithAiDialog, {
          scope: "project",
          projectName: "Bycoda",
          projectCwd: "/projects/bycoda",
          onConfirm,
          onClose,
        }),
      ),
    );

    const dialog = dialogElement();
    expect(dialog.textContent).toContain("Organize sessions with AI");
    expect(dialog.textContent).toContain("Bycoda");
    expect(dialog.textContent).toContain("No conversations or files will be deleted.");
    expect(dialog.textContent).not.toContain("Projects & groups");

    expect(findCheckbox("Group sessions into folders").checked).toBe(true);
    expect(findCheckbox("Style folders with colors, icons, and backgrounds").checked).toBe(true);
    expect(findCheckbox("Rename unclear or imported session titles").checked).toBe(true);

    const startButton = findButton("Start organizing");
    expect(startButton.getAttribute("aria-disabled")).toBeNull();

    act(() => startButton.click());
    expect(onConfirm).toHaveBeenCalledWith({
      scope: "project",
      projectName: "Bycoda",
      projectCwd: "/projects/bycoda",
      organizeFolders: true,
      styleFolders: true,
      renameSessions: true,
      organizeProjects: false,
      styleProjects: false,
      customInstructions: "",
    });
  });

  it("disables Start organizing only when all applicable checkboxes are unchecked", () => {
    const onConfirm = vi.fn();

    act(() =>
      root.render(
        createElement(OrganizeWithAiDialog, {
          scope: "project",
          onConfirm,
          onClose: vi.fn(),
        }),
      ),
    );

    act(() => {
      findCheckbox("Group sessions into folders").click();
      findCheckbox("Style folders with colors, icons, and backgrounds").click();
      findCheckbox("Rename unclear or imported session titles").click();
    });

    const startButton = findButton("Start organizing");
    expect(startButton.getAttribute("aria-disabled")).toBe("true");
    expect(buttonDescription(startButton)).toContain("Choose at least one organization action.");

    act(() => startButton.click());
    expect(onConfirm).not.toHaveBeenCalled();

    const textarea = dialogElement().querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
      );
    });
    expect(onConfirm).not.toHaveBeenCalled();

    act(() => {
      findCheckbox("Rename unclear or imported session titles").click();
    });
    expect(startButton.getAttribute("aria-disabled")).toBeNull();

    act(() => startButton.click());
    expect(onConfirm).toHaveBeenCalledWith({
      scope: "project",
      projectName: undefined,
      projectCwd: undefined,
      organizeFolders: false,
      styleFolders: false,
      renameSessions: true,
      organizeProjects: false,
      styleProjects: false,
      customInstructions: "",
    });
  });

  it("submits typed instructions on Mod+Enter and cancels on Cancel", () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    act(() =>
      root.render(
        createElement(OrganizeWithAiDialog, {
          scope: "project",
          onConfirm,
          onClose,
        }),
      ),
    );

    const textarea = dialogElement().querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea).not.toBeNull();

    act(() => {
      setTextareaValue(textarea, "Group bug fixes together.");
    });

    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
    });

    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "project",
        customInstructions: "Group bug fixes together.",
      }),
    );

    act(() => findButton("Cancel").click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("switches workspace target choices and validates only active options", () => {
    const onConfirm = vi.fn();

    act(() =>
      root.render(
        createElement(OrganizeWithAiDialog, {
          scope: "workspace",
          onConfirm,
          onClose: vi.fn(),
        }),
      ),
    );

    const dialog = dialogElement();
    expect(dialog.textContent).toContain("Organize workspace with AI");
    expect(dialog.textContent).toContain("No projects, conversations, or files will be deleted.");
    expect(findCheckbox("Group projects and tidy names").checked).toBe(true);
    expect(findCheckbox("Set colors, icons, backgrounds, and personal/work tags").checked).toBe(
      true,
    );
    expect(findCheckbox("Group sessions into folders").checked).toBe(true);

    // Switch to Projects & groups only
    act(() => findButton("Projects & groups").click());
    expect(dialog.textContent).not.toContain("Group sessions into folders");
    expect(dialog.textContent).toContain("Group projects and tidy names");

    // Uncheck both project options -> disabled even though hidden session checkboxes are still checked
    act(() => {
      findCheckbox("Group projects and tidy names").click();
      findCheckbox("Set colors, icons, backgrounds, and personal/work tags").click();
    });
    expect(findButton("Start organizing").getAttribute("aria-disabled")).toBe("true");

    // Switch to Sessions & folders -> active session options are checked, so button re-enables
    act(() => findButton("Sessions & folders").click());
    expect(dialog.textContent).not.toContain("Group projects and tidy names");
    expect(dialog.textContent).toContain("Group sessions into folders");
    expect(findButton("Start organizing").getAttribute("aria-disabled")).toBeNull();

    act(() => findButton("Start organizing").click());
    expect(onConfirm).toHaveBeenCalledWith({
      scope: "workspace",
      target: "sessions",
      projectName: undefined,
      projectCwd: undefined,
      organizeFolders: true,
      styleFolders: true,
      renameSessions: true,
      organizeProjects: false,
      styleProjects: false,
      customInstructions: "",
    });
  });
});
