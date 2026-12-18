// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  startDragging: vi.fn(async () => {}),
}));
const toggleAppMenuAt = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => native }));
vi.mock("./MenuBar", () => ({ toggleAppMenuAt }));
vi.mock("../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/tauri/platform")>()),
  IS_MAC: false,
}));

import { TitleBarBrand } from "./TitleBarLead";

function pointer(
  target: EventTarget,
  type: string,
  clientX: number,
  clientY: number,
  extra: Partial<PointerEventInit> = {},
) {
  act(() =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        pointerId: 1,
        clientX,
        clientY,
        ...extra,
      }),
    ),
  );
}

describe("TitleBarBrand window drag", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    native.startDragging.mockReset();
    native.startDragging.mockResolvedValue(undefined);
    toggleAppMenuAt.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("drags the window from the bycoda mark without opening the menu, and opens the menu on click", async () => {
    await act(async () => root.render(createElement(TitleBarBrand, { wordmark: false })));
    const brand = container.querySelector<HTMLButtonElement>("[data-title-brand]")!;
    expect(brand).not.toBeNull();

    // Small movement below threshold does not drag; clicking still opens the app menu.
    pointer(brand, "pointerdown", 10, 10);
    pointer(window, "pointermove", 12, 11);
    pointer(window, "pointerup", 12, 11);
    await act(async () => brand.click());
    expect(native.startDragging).not.toHaveBeenCalled();
    expect(toggleAppMenuAt).toHaveBeenCalledExactlyOnceWith(brand);

    // Dragging past the threshold starts native window dragging and suppresses the click menu.
    toggleAppMenuAt.mockClear();
    let finishDrag!: () => void;
    native.startDragging.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDrag = resolve;
        }),
    );
    pointer(brand, "pointerdown", 10, 10);
    pointer(window, "pointermove", 20, 10);
    expect(brand.dataset.dragging).toBe("true");
    expect(native.startDragging).toHaveBeenCalledOnce();
    await act(async () => brand.click());
    expect(toggleAppMenuAt).not.toHaveBeenCalled();

    await act(async () => {
      finishDrag();
      await Promise.resolve();
    });
    expect(brand.dataset.dragging).toBeUndefined();

    // A subsequent ordinary click works normally again.
    await act(async () => brand.click());
    expect(toggleAppMenuAt).toHaveBeenCalledExactlyOnceWith(brand);
  });
});
