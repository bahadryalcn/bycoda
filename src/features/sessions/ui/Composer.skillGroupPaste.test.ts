// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Composer } from "./Composer";

vi.mock("./useComposerSlashInventory", async (importOriginal) => {
  const original = await importOriginal<typeof import("./useComposerSlashInventory")>();
  return {
    ...original,
    useComposerSlashInventory: (
      input: Parameters<typeof original.useComposerSlashInventory>[0],
    ) => ({
      ...original.useComposerSlashInventory(input),
      skillGroups: [
        {
          kind: "template",
          scope: "template",
          source: "bycoda",
          templateId: "skill-group:design",
          groupId: "design",
          name: "Design",
          invocation: "group-design",
          description: "a, b",
          memberCount: 2,
          members: ["a", "b"],
          body: "",
        },
      ],
    }),
  };
});

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

it("pastes a copied sent message's skill group members as the group token", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(Composer, {
          focused: false,
          harness: "codex",
          model: "",
          runtimeMode: "supervised",
          executionCwd: "/repo",
          initialDraft: "Go ",
          hideTopBar: true,
          onFocus: vi.fn(),
          onCwdChange: vi.fn(),
          onModelChange: vi.fn(),
          onRuntimeModeChange: vi.fn(),
          onSubmit: vi.fn(),
        }),
      ),
    );
    const textarea = container.querySelector("textarea")!;
    textarea.setSelectionRange(3, 3);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: (type: string) => (type === "text/plain" ? "fix /a /b now" : ""),
        files: [],
        items: [],
      },
    });
    await act(async () => textarea.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(textarea.value).toBe("Go fix /group-design now");
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
