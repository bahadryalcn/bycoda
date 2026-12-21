// @vitest-environment happy-dom
import { it, expect, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ServersQuickJump, matchesServer } from "./ServersQuickJump";
import type { ServerRecord } from "../model/serverInventory";
const saved = {
  id: "a",
  kind: "ssh",
  name: "Build",
  metadata: { tags: ["prod"], group: "team" },
  sshEndpoint: { host: "old" },
  effectiveSshEndpoint: { host: "new", user: "ops", port: 2222 },
} as ServerRecord;
it("finds inherited destinations and organizational metadata", () => {
  for (const query of ["BUILD", "Team", "prod", "ops@new", "2222"])
    expect(matchesServer(saved, query)).toBe(true);
  expect(matchesServer(saved, "old")).toBe(false);
});
it("ignores hidden catalogs, editors, IME and dialogs and separates inspection from connection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div"),
    root = createRoot(node),
    onInspect = vi.fn(),
    onConnect = vi.fn(),
    onQuick = vi.fn();
  document.body.append(node);
  const host: ServerRecord = {
    id: "b",
    kind: "host",
    name: "Host",
    metadata: { tags: [], favorite: false },
  };
  const render = (visible: boolean) =>
    act(async () =>
      root.render(
        createElement(ServersQuickJump, {
          servers: [saved, host],
          visible,
          onInspect,
          onConnect,
          onQuick,
          canConnect: (s) => s.kind === "ssh",
        }),
      ),
    );
  const press = (target: EventTarget = window, isComposing = false) =>
    act(async () => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, isComposing }),
      );
    });
  const actions = (label: string) =>
    Array.from(document.querySelectorAll("button")).filter(
      (button) => button.textContent === label,
    );
  try {
    await render(false);
    await press();
    await render(true);
    const input = document.createElement("input");
    node.append(input);
    await press(input);
    input.remove();
    await press(window, true);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    node.append(dialog);
    await press();
    dialog.remove();
    expect(actions("Inspect")).toHaveLength(0);
    await press();
    expect(actions("Connect")).toHaveLength(1);
    await act(async () => actions("Inspect")[0].click());
    expect(onInspect).toHaveBeenCalledWith(host);
    expect(onConnect).not.toHaveBeenCalled();
    await press();
    await act(async () => actions("Quick Connect")[0].click());
    expect(onQuick).toHaveBeenCalledOnce();
    expect(onConnect).not.toHaveBeenCalled();
    await press();
    await act(async () => actions("Connect")[0].click());
    expect(onConnect).toHaveBeenCalledWith(saved);
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});
