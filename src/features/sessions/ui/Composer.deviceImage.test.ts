// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Composer } from "./Composer";
import { attachDeviceImage, type DeviceImageDraft } from "../../devices/deviceImageComposer";
import { clearComposerDraft, getComposerAttachments } from "../model/draftCache";
import { extractChatCitations } from "../model/chatCitation";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []), isTauri: () => false }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

const image: DeviceImageDraft = {
  device: {
    id: "sim",
    name: "iPhone",
    platform: "ios",
    version: "27",
    booted: true,
    physical: false,
  },
  computer: { label: "MacBook", target: { kind: "machine", machineId: "mac" } },
  frame: {
    mime: "image/png",
    base64:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=",
    capturedAt: "2026-10-26T10:00:00Z",
  },
  comment: "Make the marked control easier to read",
};

it.each([false, true])(
  "keeps the draft and device note without submitting (review: %s)",
  async (review) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const submit = vi.fn();
    const onDraftChange = vi.fn<(text: string) => void>();
    clearComposerDraft("device-image-session");
    try {
      await act(async () =>
        root.render(
          createElement(Composer, {
            sessionId: "device-image-session",
            cwd: "/project",
            executionCwd: "/project",
            focused: false,
            harness: "codex",
            model: "",
            runtimeMode: "supervised",
            hideTopBar: true,
            initialDraft: "Please adjust this",
            onDraftChange,
            onFocus: vi.fn(),
            onCwdChange: vi.fn(),
            onModelChange: vi.fn(),
            onRuntimeModeChange: vi.fn(),
            onSubmit: submit,
          }),
        ),
      );
      await act(async () =>
        attachDeviceImage(
          "/project",
          "device-image-session",
          review ? { ...image, intent: "review" } : image,
        ),
      );
      const text = container.querySelector("textarea")!.value;
      expect(text).toBe(
        "Please adjust this [Image 1 · device-screen.png · 68 B] [quote1] " +
          (review
            ? "Review this screenshot for layout, clipping and contrast issues. Suggest fixes."
            : ""),
      );
      const { citations } = extractChatCitations(onDraftChange.mock.lastCall?.[0] ?? "");
      expect(citations).toHaveLength(1);
      expect(citations[0]).toMatchObject({
        comment: image.comment,
        tool: { kind: "device", label: "iPhone" },
      });
      expect(citations[0].text).toContain("iPhone · iOS 27 simulator");
      expect(citations[0].text).toContain("on MacBook (machine mac)");
      expect(getComposerAttachments("device-image-session")).toEqual([
        expect.objectContaining({
          name: "device-screen.png",
          kind: "image",
          data: image.frame.base64,
        }),
      ]);
      expect(submit).not.toHaveBeenCalled();
      await act(async () =>
        root.render(
          createElement(Composer, {
            sessionId: "device-image-session",
            cwd: "/project",
            executionCwd: "/project",
            focused: false,
            harness: "codex",
            model: "",
            runtimeMode: "supervised",
            hideTopBar: true,
            disabled: true,
            onFocus: vi.fn(),
            onCwdChange: vi.fn(),
            onModelChange: vi.fn(),
            onRuntimeModeChange: vi.fn(),
            onSubmit: submit,
          }),
        ),
      );
      expect(() => attachDeviceImage("/project", "device-image-session", image)).toThrow(
        "originating conversation",
      );
      expect(container.querySelector("textarea")!.value).toBe(text);
      await act(async () => root.unmount());
    } finally {
      container.remove();
      clearComposerDraft("device-image-session");
      vi.unstubAllGlobals();
    }
  },
);
