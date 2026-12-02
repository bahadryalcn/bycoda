// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Session } from "../model/session";
import { LiveSessionBackground } from "./LiveSessionBlocks";

const background = vi.hoisted(() => ({
  effect: "none",
  usePaneSession: vi.fn(),
  renderLayer: vi.fn(),
}));

vi.mock("../model/sessionsStore", () => ({
  usePaneSession: background.usePaneSession,
  usePaneSessionBlocks: vi.fn(),
}));
vi.mock("../model/reactiveReads", () => ({ useDelegatedCardBlocks: vi.fn() }));
vi.mock("../hooks/useSessionSshActivity", () => ({ useSessionSshActivity: vi.fn() }));
vi.mock("../../settings/public/LiveBackgroundCanvas", () => ({
  useLiveBackground: () => background.effect,
  LiveBackgroundLayer: (props: unknown) => {
    background.renderLayer(props);
    return null;
  },
}));

it("follows streamed text only for a visible scene, and uses the remote snapshot there", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const fallback = { busy: true, blocks: [{ role: "assistant", streaming: true, text: "hello" }] };
  const render = (visible: boolean, follow = true) =>
    act(() =>
      root.render(
        createElement(LiveSessionBackground, {
          sessionId: "session",
          fallback: fallback as Session,
          visible,
          active: true,
          follow,
        }),
      ),
    );
  try {
    render(true);
    expect(background.usePaneSession).not.toHaveBeenCalled();
    expect(background.renderLayer).not.toHaveBeenCalled();

    background.effect = "neural-tree";
    render(false);
    expect(background.usePaneSession).not.toHaveBeenCalled();
    render(true);
    expect(background.usePaneSession).toHaveBeenCalledWith("session", true);
    expect(background.renderLayer).toHaveBeenLastCalledWith(
      expect.objectContaining({ speech: 5, activity: 17 }),
    );

    background.usePaneSession.mockClear();
    render(true, false);
    expect(background.usePaneSession).not.toHaveBeenCalled();
    expect(background.renderLayer).toHaveBeenLastCalledWith(
      expect.objectContaining({ speech: 5, activity: 17 }),
    );
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
