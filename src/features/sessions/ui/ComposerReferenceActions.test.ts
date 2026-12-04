// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ComposerReferenceActions } from "./ComposerReferenceActions";

it("reads no layout without references and measures once per frame with them", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const host = document.createElement("div");
  const scroll = document.createElement("div");
  const mirror = document.createElement("span");
  const input = document.createElement("textarea");
  const mount = document.createElement("div");
  scroll.append(mirror);
  host.append(scroll, input);
  document.body.append(host, mount);
  const paint = createRef<HTMLSpanElement>();
  const field = createRef<HTMLTextAreaElement>();
  paint.current = mirror;
  field.current = input;
  const layout = vi.spyOn(host, "getBoundingClientRect");
  const root = createRoot(mount);
  try {
    await act(async () =>
      root.render(
        createElement(ComposerReferenceActions, { paint, field, attachments: [], groups: [] }),
      ),
    );
    await act(async () => {
      mirror.textContent = "**bold**";
    });
    for (const run of frames.splice(0)) await act(async () => run(0));
    expect(layout).not.toHaveBeenCalled();

    const reference = document.createElement("span");
    reference.dataset.composerReference = "url";
    reference.dataset.referenceValue = "https://example.com";
    await act(async () => {
      mirror.append(reference);
    });
    await act(async () => {
      reference.textContent = "https://example.com";
    });
    expect(frames).toHaveLength(1);
    await act(async () => frames.splice(0)[0](0));
    expect(layout).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
    mount.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
