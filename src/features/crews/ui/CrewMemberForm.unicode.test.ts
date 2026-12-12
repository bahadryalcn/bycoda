// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CrewMemberForm } from "./CrewMemberForm";
import type { CrewAgent } from "../model/crew";

vi.mock("./MemberModelSection", () => ({ MemberModelSection: () => null }));
vi.mock("./MemberToolsPicker", () => ({ MemberToolsPicker: () => null }));
vi.mock("./MemberAvatar", () => ({ MemberAvatar: () => null }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it("keeps presets available while typing and only applies a role's suggestion when picked", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const change = vi.fn();
  const render = (name: string, role: CrewAgent["role"]) =>
    act(async () =>
      root.render(
        createElement(CrewMemberForm, {
          cwd: "/project",
          agent: {
            id: "member",
            name,
            role,
            instructions: "Keep me",
            candidates: [],
            selection: "fixed",
          },
          onChange: change,
        }),
      ),
    );
  try {
    await render("", "specialist");
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    expect(trigger?.textContent).toContain("Suggested roles");
    expect(container.textContent).not.toContain("Technical writer");
    await render("Custom", "coordinator");
    expect(container.contains(trigger)).toBe(true);
    await act(async () => trigger!.click());
    expect(change).not.toHaveBeenCalled();
    const lead = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (row) => row.textContent === "Project lead",
    );
    await act(async () => lead!.click());
    expect(change).toHaveBeenCalledWith({ name: "Project lead" });
    expect(container.querySelector("textarea")?.value).toBe("Keep me");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("keeps the Host group-name UTF16 budget without splitting an emoji", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const change = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(CrewMemberForm, {
          cwd: "/project",
          agent: {
            id: "member",
            name: "Name",
            role: "specialist",
            instructions: "",
            candidates: [],
          } as unknown as CrewAgent,
          onChange: change,
          groups: true,
        }),
      ),
    );
    const field = container.querySelector<HTMLInputElement>(
      'input[placeholder="UI, Mobile, Backend…"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field,
        `${"a".repeat(39)}🚀`,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(change).toHaveBeenCalledWith({ groups: ["a".repeat(39)] });
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
