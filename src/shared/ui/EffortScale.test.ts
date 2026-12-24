// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { EffortScale } from "./EffortScale";

it("names and describes every level, keeps modes last, and supports keyboard selection and disabled state", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const change = vi.fn();
  const options = [
    { value: "ultra", label: "Ultra" },
    { value: "low", label: "Low" },
    { value: "high", label: "A very long translated high effort label" },
  ];
  const render = (value: string, disabled = false) =>
    act(async () =>
      root.render(
        createElement(EffortScale, {
          options,
          value,
          disabled,
          defaultValue: "high",
          label: "Effort",
          onValueChange: change,
        }),
      ),
    );
  try {
    await render("high");
    const radios = [...node.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios).toHaveLength(3);
    // Ultra is offered first here but is a mode, so it follows the levels.
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Low",
      "A very long translated high effort label",
      "Ultra",
    ]);
    expect(radios.map((radio) => radio.hasAttribute("data-effort-mode"))).toEqual([
      false,
      false,
      true,
    ]);
    expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    // Every level says what it is for before it is chosen; the model's own level is marked.
    const about = ["For quick answers", "For hard problems · Default", "Splits work across agents"];
    expect(
      radios.map(
        (radio) => document.getElementById(radio.getAttribute("aria-describedby")!)?.textContent,
      ),
    ).toEqual(about);
    expect(node.querySelector('[role="switch"]')).toBeNull();
    await act(async () =>
      radios[1].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })),
    );
    expect(change).toHaveBeenLastCalledWith("ultra");
    expect(document.activeElement).toBe(radios[2]);
    await act(async () => radios[0].click());
    expect(change).toHaveBeenLastCalledWith("low");
    await render("", true);
    expect(node.querySelector('[aria-checked="true"]')).toBeNull();
    expect(
      [...node.querySelectorAll<HTMLButtonElement>('[role="radio"]')].every(
        (radio) => radio.disabled,
      ),
    ).toBe(true);
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it("follows a drag along the capsule and sends one level when it ends", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const change = vi.fn();
  const values = ["low", "medium", "high", "max", "ultra"];
  try {
    await act(async () =>
      root.render(
        createElement(EffortScale, {
          options: values.map((value) => ({ value, label: value.toUpperCase() })),
          value: "low",
          label: "Effort",
          onValueChange: change,
        }),
      ),
    );
    const track = node.querySelector<HTMLElement>("[data-heat]")!;
    track.getBoundingClientRect = () => ({ left: 0, right: 400, width: 400 }) as DOMRect;
    const tile = node.querySelector<HTMLButtonElement>("[data-effort-level]")!;
    const control = node.querySelector<HTMLElement>('[role="presentation"]')!;
    control.setPointerCapture = vi.fn();
    const readout = () => node.querySelector("[data-effort-readout]")!.textContent;
    const send = (type: string, clientX: number, buttons = 1) =>
      act(async () => {
        tile.dispatchEvent(
          new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons, clientX }),
        );
      });
    // A press that barely moves stays a press.
    await send("pointerdown", 20);
    await send("pointermove", 22);
    expect(readout()).toContain("LOW");
    await send("pointermove", 250);
    expect(readout()).toContain("HIGH");
    expect(track.dataset.heat).toBe("3");
    await send("pointermove", 900);
    expect(readout()).toContain("MAX");
    expect(change).not.toHaveBeenCalled();
    await send("pointerup", 900, 0);
    // The click that closes the drag lands on the pressed level and must not choose it again.
    await act(async () => {
      tile.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(change.mock.calls).toEqual([["max"]]);
    // A cancelled drag chooses nothing, and the next click works.
    await send("pointerdown", 20);
    await send("pointermove", 250);
    await send("pointercancel", 250, 0);
    expect(change).toHaveBeenCalledTimes(1);
    await send("pointerdown", 150);
    await send("pointerup", 150, 0);
    await act(async () => {
      node
        .querySelectorAll<HTMLButtonElement>("[data-effort-level]")[1]
        .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(change).toHaveBeenLastCalledWith("medium");
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it("can drop the visible label when a row already names the scale", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  try {
    await act(async () =>
      root.render(
        createElement(EffortScale, {
          options: [
            { value: "low", label: "Low" },
            { value: "high", label: "High" },
          ],
          value: "high",
          label: "Subagent max effort",
          showLabel: false,
          onValueChange: vi.fn(),
        }),
      ),
    );
    expect(node.textContent).not.toContain("Subagent max effort");
    expect(node.textContent).toContain("High");
    expect(node.querySelector('[role="radiogroup"]')?.getAttribute("aria-label")).toBe(
      "Subagent max effort",
    );
  } finally {
    await act(async () => root.unmount());
    node.remove();
  }
});

it("has an Automatic switch: the inherited level is marked, a level or the switch leaves it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const change = vi.fn();
  const automaticChange = vi.fn();
  const options = [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
  ];
  const render = (value: string, inheritedValue?: string) =>
    act(async () =>
      root.render(
        createElement(EffortScale, {
          options,
          value,
          inheritedValue,
          automatic: { on: !value, onChange: automaticChange },
          label: "Effort",
          onValueChange: change,
        }),
      ),
    );
  const flags = (attr: string) =>
    [...node.querySelectorAll('[role="radio"]')].map((radio) => radio.hasAttribute(attr));
  const toggle = () => node.querySelector<HTMLButtonElement>('[role="switch"]')!;
  try {
    await render("", "medium");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(toggle().textContent).toContain("Automatic");
    expect(node.querySelector("[data-automatic]")).not.toBeNull();
    expect(flags("data-inherited")).toEqual([false, true, false]);
    expect(node.querySelector('[role="radio"][aria-checked="true"]')).toBeNull();
    // A level pressed while Automatic is on turns it off by choosing that level.
    await act(async () => node.querySelectorAll<HTMLButtonElement>('[role="radio"]')[2].click());
    expect(change).toHaveBeenLastCalledWith("high");
    // Switching Automatic off lands on the inherited level.
    await act(async () => toggle().click());
    expect(change).toHaveBeenLastCalledWith("medium");
    expect(automaticChange).not.toHaveBeenCalled();

    await render("high", "medium");
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(node.querySelector("[data-automatic]")).toBeNull();
    expect(flags("data-inherited")).toEqual([false, false, false]);
    expect(
      node.querySelector('[aria-checked="true"][role="radio"]')?.getAttribute("aria-label"),
    ).toBe("High");
    // Switching Automatic on hands clearing the level to the caller.
    await act(async () => toggle().click());
    expect(automaticChange).toHaveBeenLastCalledWith(true);

    // Without an inherited level, leaving Automatic starts in the middle of the scale.
    await render("");
    expect(flags("data-inherited")).toEqual([false, false, false]);
    await act(async () => toggle().click());
    expect(change).toHaveBeenLastCalledWith("medium");
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});
