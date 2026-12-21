// @vitest-environment happy-dom
import { it, expect, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { SkillQuickJump } from "./SkillQuickJump";
it("scopes Mod+K, wraps the keyboard selection, and jumps to a machine", async () => {
  const host = document.createElement("div");
  host.dataset.skillsWorkspace = "";
  document.body.append(host);
  const root = createRoot(host);
  const machine = { environmentId: "mac", name: "Mac", cwd: "" };
  const onMachine = vi.fn();
  function Harness() {
    const [mode, setMode] = useState<"all" | "machines" | null>(null);
    return createElement(SkillQuickJump, {
      mode,
      setMode,
      entries: [],
      groups: [],
      machines: [{ ...machine, environmentId: "win", name: "Win" }, machine],
      onSkill: vi.fn(),
      onGroup: vi.fn(),
      onMachine,
    });
  }
  const key = async (target: Element, key: string, options: KeyboardEventInit = {}) =>
    act(async () => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
      );
    });
  try {
    await act(async () => root.render(createElement(Harness)));
    const trigger = host.querySelector("button")!;
    const input = document.createElement("input");
    host.append(input);
    await key(input, "k", { ctrlKey: true });
    await key(trigger, "k", { metaKey: true, isComposing: true });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const dialog = document.createElement("dialog");
    dialog.open = true;
    document.body.append(dialog);
    await key(trigger, "k", { ctrlKey: true });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    dialog.remove();
    trigger.focus();
    await key(trigger, "k", { metaKey: true });
    const firstSearch = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    firstSearch.focus();
    await key(firstSearch, "Escape");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await key(trigger, "k", { ctrlKey: true });
    const search = document.querySelector('[role="dialog"] input')!;
    expect(search).toBeTruthy();
    await key(search, "ArrowUp");
    await key(search, "ArrowDown");
    await key(search, "ArrowUp");
    await key(search, "Enter");
    expect(onMachine).toHaveBeenCalledWith(machine);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
