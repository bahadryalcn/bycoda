// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DragDropEvent } from "@tauri-apps/api/webview";

const mocks = vi.hoisted(() => ({
  handler: null as ((event: { payload: DragDropEvent }) => void) | null,
  attachmentsFromPaths: vi.fn(),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (fn: (event: { payload: DragDropEvent }) => void) => {
      mocks.handler = fn;
      return () => {
        if (mocks.handler === fn) mocks.handler = null;
      };
    },
  }),
}));

vi.mock("../model/attachments", async (importActual) => ({
  ...(await importActual<typeof import("../model/attachments")>()),
  attachmentsFromPaths: (...args: unknown[]) => mocks.attachmentsFromPaths(...args),
}));

import { useComposerFileDrop } from "./useComposerFileDrop";

function DropComposer({ id, onFiles }: { id: string; onFiles: (files: unknown[]) => void }) {
  const [boxRef] = useState<{ current: HTMLDivElement | null }>(() => ({ current: null }));
  const [sinkRef] = useState(() => ({
    current: {
      attachmentsSupported: true,
      remote: false,
      addAttachments: (incoming: unknown[]) => onFiles(incoming),
    },
  }));
  useComposerFileDrop({
    boxRef,
    enabled: true,
    disabled: false,
    attachmentsSupported: true,
    sinkRef,
    readDroppedAttachments: (load) => {
      void load(() => {}).then((items) => onFiles(items));
    },
    setPasteError: vi.fn(),
  });
  return createElement("div", { ref: boxRef, "data-composer-box": id }, id);
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.handler = null;
  mocks.attachmentsFromPaths.mockReset();
  mocks.attachmentsFromPaths.mockResolvedValue([{ id: "att-1", name: "photo.png" }]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("delivers a native OS file drop only to the topmost composer, never a covered one underneath", async () => {
  const onMainFiles = vi.fn();
  const onSideFiles = vi.fn();
  await act(async () => {
    root.render(
      createElement(
        "div",
        null,
        createElement(DropComposer, { id: "main", onFiles: onMainFiles }),
        createElement(DropComposer, { id: "side", onFiles: onSideFiles }),
      ),
    );
  });

  const mainEl = container.querySelector<HTMLDivElement>('[data-composer-box="main"]')!;
  const sideEl = container.querySelector<HTMLDivElement>('[data-composer-box="side"]')!;
  const rect = {
    left: 0,
    top: 0,
    right: 400,
    bottom: 200,
    width: 400,
    height: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  };
  vi.spyOn(mainEl, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(sideEl, "getBoundingClientRect").mockReturnValue(rect);
  const origElementFromPoint = document.elementFromPoint;
  document.elementFromPoint = vi.fn(() => sideEl);

  try {
    await act(async () => {
      mocks.handler?.({
        payload: {
          type: "drop",
          paths: ["/tmp/photo.png"],
          position: { x: 100, y: 100 } as never,
        },
      });
    });
    expect(onSideFiles).toHaveBeenCalledOnce();
    expect(onMainFiles).not.toHaveBeenCalled();
  } finally {
    document.elementFromPoint = origElementFromPoint;
  }
});
