// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ComposerAddMenu } from "./ComposerAddMenu";

it("opens the file picker straight from the plus button without a menu", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onUpload = vi.fn();
  try {
    await act(async () => root.render(createElement(ComposerAddMenu, { onUpload })));
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Upload file"]')!;
    expect(button.getAttribute("aria-haspopup")).toBeNull();
    await act(async () => button.click());
    expect(onUpload).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="menu"]')).toBeNull();

    await act(async () =>
      root.render(
        createElement(ComposerAddMenu, { onUpload, uploadUnavailable: "No attachments here" }),
      ),
    );
    await act(async () => button.click());
    expect(onUpload).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
