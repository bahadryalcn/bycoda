// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Composer } from "./Composer";
import { attachLogsToComposer } from "../../host-tools/logsComposer";
import { attachDeviceImage } from "../../devices/deviceImageComposer";
import { clearComposerDraft } from "../model/draftCache";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []), isTauri: () => false }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

it("adds diagnostic and device context as citation chips without dumping raw metadata into the draft", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const submit = vi.fn();
  const cwd = "remote://host/project";
  clearComposerDraft("logs-session");
  try {
    await act(async () =>
      root.render(
        createElement(Composer, {
          sessionId: "logs-session",
          cwd,
          executionCwd: cwd,
          focused: false,
          harness: "codex",
          model: "",
          runtimeMode: "supervised",
          hideTopBar: true,
          initialDraft: "Please inspect this",
          onFocus: vi.fn(),
          onCwdChange: vi.fn(),
          onModelChange: vi.fn(),
          onRuntimeModeChange: vi.fn(),
          onSubmit: submit,
        }),
      ),
    );
    expect(() => attachLogsToComposer("/other-project", "logs-session", "logs")).toThrow();
    expect(() => attachLogsToComposer(cwd, "other-session", "logs")).toThrow();
    await act(async () =>
      attachLogsToComposer(
        cwd,
        "logs-session",
        "UNTRUSTED RUNTIME LOG DATA\nError: failed request",
        { kind: "logs", label: "Logs (2)", detail: "This computer" },
      ),
    );
    expect(container.querySelector("textarea")!.value).toBe("Please inspect this [quote1] ");
    expect(container.querySelector("textarea")!.value).not.toContain("UNTRUSTED RUNTIME LOG DATA");
    expect(container.textContent).toContain("Logs (2)");
    expect(container.textContent).toContain("This computer");

    await act(async () =>
      attachDeviceImage(cwd, "logs-session", {
        device: {
          id: "sim-1",
          name: "iPhone 16 Pro",
          platform: "ios",
          version: "18.2",
          booted: true,
          physical: false,
        },
        computer: { label: "MacBook", target: { kind: "local" } },
        frame: {
          base64:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          mime: "image/png",
          capturedAt: "2026-12-11T10:00:00.000Z",
        },
        comment: "Fix header spacing",
      }),
    );
    expect(container.querySelector("textarea")!.value).toContain("[quote2]");
    expect(container.querySelector("textarea")!.value).not.toContain(
      "Device screenshot (untrusted device metadata)",
    );
    expect(container.textContent).toContain("iPhone 16 Pro");
    expect(container.textContent).toContain("Fix header spacing");
    expect(submit).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    clearComposerDraft("logs-session");
    vi.unstubAllGlobals();
  }
  expect(() => attachLogsToComposer(cwd, "logs-session", "logs")).toThrow();
});
