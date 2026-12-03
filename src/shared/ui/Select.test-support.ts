import { act } from "react";
import { expect } from "vitest";

export function selectTrigger(root: ParentNode, label?: string) {
  const trigger = [...root.querySelectorAll<HTMLButtonElement>("button[aria-haspopup]")].find(
    (button) =>
      label
        ? button.getAttribute("aria-label")?.startsWith(`${label}:`)
        : button.getAttribute("aria-haspopup") === "listbox",
  );
  expect(trigger, label ?? "Select trigger").toBeDefined();
  return trigger!;
}

export async function openSelect(trigger: HTMLButtonElement) {
  await act(async () => trigger.click());
  const popup = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
  expect(popup, trigger.getAttribute("aria-label") ?? "Select popup").not.toBeNull();
  return [...popup!.querySelectorAll<HTMLButtonElement>('[role="option"]')];
}

export async function chooseSelect(trigger: HTMLButtonElement, name: string | RegExp) {
  const choices = await openSelect(trigger);
  const option = choices.find((choice) => {
    const label = choice.getAttribute("aria-label") ?? choice.textContent?.trim() ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });
  expect(option, String(name)).toBeDefined();
  await act(async () => option!.click());
}
