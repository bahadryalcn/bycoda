import { describe, expect, it, vi } from "vitest";
import { applyBrowserInput } from "./browser-input";

const viewport = { width: 1280, height: 720 };
function fakePage() {
  return {
    mouse: {
      click: vi.fn(async () => {}),
      wheel: vi.fn(async () => {}),
      move: vi.fn(async () => {}),
      down: vi.fn(async () => {}),
      up: vi.fn(async () => {}),
    },
    keyboard: {
      type: vi.fn(async () => {}),
      press: vi.fn(async () => {}),
      down: vi.fn(async () => {}),
      up: vi.fn(async () => {}),
    },
  };
}

describe("applyBrowserInput", () => {
  it("navigates browser history without sending a synthetic page key", async () => {
    const page = { ...fakePage(), goBack: vi.fn(async () => {}), goForward: vi.fn(async () => {}) };
    await applyBrowserInput(page, { kind: "history", direction: "back" }, viewport);
    await applyBrowserInput(page, { kind: "history", direction: "forward" }, viewport);
    expect(page.goBack).toHaveBeenCalledOnce();
    expect(page.goForward).toHaveBeenCalledOnce();
    expect(page.keyboard.press).not.toHaveBeenCalled();
    await expect(
      applyBrowserInput(page, { kind: "history", direction: "reload" }, viewport),
    ).rejects.toThrow("Invalid browser history direction");
  });
  it("presses named keys and shortcuts with modifiers", async () => {
    const page = fakePage();
    await applyBrowserInput(page, { kind: "key", key: "Z", modifiers: ["Control"] }, viewport);
    await applyBrowserInput(page, { kind: "key", key: "Tab", modifiers: ["Shift"] }, viewport);
    await applyBrowserInput(page, { kind: "key", key: "F5" }, viewport);
    expect(page.keyboard.press.mock.calls).toEqual([["Control+z"], ["Shift+Tab"], ["F5"]]);
  });

  it("accepts a whole shortcut in key, in the spellings agents use", async () => {
    const page = fakePage();
    for (const key of ["Control+K", "ctrl+k", "Cmd+Shift+P", "esc", "Alt+ArrowLeft", "Control+1"])
      await applyBrowserInput(page, { kind: "key", key }, viewport);
    await applyBrowserInput(
      page,
      { kind: "key", key: "Control+K", modifiers: ["Control", "Shift"] },
      viewport,
    );
    // A page compares event.key with "k"; an upper-case letter would reach it as "K".
    expect(page.keyboard.press.mock.calls.flat()).toEqual([
      "Control+k",
      "Control+k",
      "Meta+Shift+p",
      "Escape",
      "Alt+ArrowLeft",
      "Control+1",
      "Control+Shift+k",
    ]);
  });

  it("rejects keys and modifiers outside the allow-list", async () => {
    const page = fakePage();
    for (const key of ["Hyper+A", "Control+", "Control", "MediaPlayPause", "", 5])
      await expect(applyBrowserInput(page, { kind: "key", key }, viewport)).rejects.toThrow(
        /^Unsupported browser key\. .*"Control\+K".*kind "text"/,
      );
    await expect(
      applyBrowserInput(page, { kind: "key", key: "A", modifiers: ["Hyper"] }, viewport),
    ).rejects.toThrow("Unsupported browser key modifiers");
    expect(page.keyboard.press).not.toHaveBeenCalled();
  });

  it("keeps pointer, scroll and text bounds", async () => {
    const page = fakePage();
    await applyBrowserInput(
      page,
      { kind: "pointer", action: "down", x: 10, y: 20, button: "right" },
      viewport,
    );
    expect(page.mouse.move).toHaveBeenCalledWith(10, 20);
    expect(page.mouse.down).toHaveBeenCalledWith({ button: "right" });
    await expect(
      applyBrowserInput(page, { kind: "click", x: 1280, y: 0 }, viewport),
    ).rejects.toThrow("Invalid click position");
    await expect(applyBrowserInput(page, { kind: "scroll", y: 2001 }, viewport)).rejects.toThrow(
      "Invalid scroll distance",
    );
    await expect(applyBrowserInput(page, { kind: "text", text: "a\0" }, viewport)).rejects.toThrow(
      "Invalid browser text",
    );
    await expect(applyBrowserInput(page, { kind: "drag" }, viewport)).rejects.toThrow(
      "Unsupported browser input",
    );
  });

  it("forwards a modified double-click and clears modifiers after a failed event", async () => {
    const page = fakePage();
    const pointer = {
      kind: "pointer",
      x: 10,
      y: 20,
      button: "left",
      clickCount: 2,
      modifiers: ["Control"],
    };
    await applyBrowserInput(page, { ...pointer, action: "down" }, viewport);
    expect(page.mouse.down).toHaveBeenCalledWith({ button: "left", clickCount: 2 });
    expect(page.keyboard.down).toHaveBeenCalledWith("Control");
    expect(page.keyboard.up).toHaveBeenCalledWith("Control");
    page.mouse.up.mockRejectedValueOnce(new Error("page gone"));
    await expect(applyBrowserInput(page, { ...pointer, action: "up" }, viewport)).rejects.toThrow(
      "page gone",
    );
    expect(page.mouse.up).toHaveBeenCalledWith({ button: "left", clickCount: 2 });
    expect(page.keyboard.up).toHaveBeenCalledTimes(2);
    await expect(
      applyBrowserInput(page, { ...pointer, action: "down", clickCount: 4 }, viewport),
    ).rejects.toThrow("Invalid pointer click count");
  });
});

describe("pointer cursor", () => {
  it("reports the page cursor keyword and never a page-supplied value", async () => {
    const page = { ...fakePage(), evaluate: vi.fn(async () => "pointer" as unknown) };
    const move = { kind: "pointer", action: "move", x: 5, y: 5 };
    expect(await applyBrowserInput(page as never, move, viewport)).toBe("pointer");
    page.evaluate.mockResolvedValueOnce("url(https://example.test/c.png)");
    expect(await applyBrowserInput(page as never, move, viewport)).toBe("default");
    page.evaluate.mockRejectedValueOnce(new Error("Execution context was destroyed"));
    expect(await applyBrowserInput(page as never, move, viewport)).toBeUndefined();
    expect(await applyBrowserInput(page as never, { kind: "scroll", y: 10 }, viewport)).toBe(
      undefined,
    );
  });
});

describe("coordinate hover and extra clicks", () => {
  it("double and right clicks pass the click count and button to the mouse", async () => {
    const page = fakePage();
    await applyBrowserInput(page, { kind: "doubleClick", x: 10, y: 20 }, viewport);
    await applyBrowserInput(page, { kind: "rightClick", x: 11, y: 21 }, viewport);
    expect(page.mouse.click.mock.calls).toEqual([
      [10, 20, { clickCount: 2 }],
      [11, 21, { button: "right" }],
    ]);
    for (const kind of ["doubleClick", "rightClick"])
      await expect(applyBrowserInput(page, { kind, x: 1280, y: 0 }, viewport)).rejects.toThrow(
        "Invalid click position",
      );
    expect(page.mouse.click).toHaveBeenCalledTimes(2);
  });

  it("hover moves the pointer without pressing and reports the cursor", async () => {
    const page = { ...fakePage(), evaluate: vi.fn(async () => "pointer" as unknown) };
    expect(await applyBrowserInput(page as never, { kind: "hover", x: 7, y: 8 }, viewport)).toBe(
      "pointer",
    );
    expect(page.mouse.move).toHaveBeenCalledWith(7, 8);
    expect(page.mouse.down).not.toHaveBeenCalled();
    expect(page.mouse.click).not.toHaveBeenCalled();
    await expect(
      applyBrowserInput(page as never, { kind: "hover", x: -1, y: 8 }, viewport),
    ).rejects.toThrow("Invalid hover position");
    const { move: _move, ...mouse } = page.mouse;
    await expect(
      applyBrowserInput({ ...page, mouse } as never, { kind: "hover", x: 1, y: 1 }, viewport),
    ).rejects.toThrow("Pointer input is unavailable");
  });

  it("element-only kinds need a ref and are never run at coordinates", async () => {
    const page = fakePage();
    for (const kind of ["select", "check", "upload", "drag"])
      await expect(
        applyBrowserInput(page, { kind, x: 5, y: 5, values: ["a"], paths: ["/a"] }, viewport),
      ).rejects.toThrow("Unsupported browser input");
    expect(page.mouse.click).not.toHaveBeenCalled();
    expect(page.mouse.move).not.toHaveBeenCalled();
  });
});
