// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useBrowserFrameStream } from "./useBrowserFrameStream";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));

type Options = Parameters<typeof useBrowserFrameStream>[0];

function packet(sequence: number, documentId: string) {
  const header = new TextEncoder().encode(
    JSON.stringify({ documentId, navigationId: "n", width: 10, height: 10 }),
  );
  const bytes = new Uint8Array(10 + header.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, sequence);
  view.setUint16(4, header.length);
  bytes.set(header, 6);
  bytes.set([255, 216, 255, 217], 6 + header.length);
  return bytes.buffer;
}

/** The native viewer: answers with its newest packet once it differs from `after`. */
function viewer(sequence: number, documentId: string) {
  return {
    read: vi.fn(async (after: number) => {
      if (after !== sequence) return packet(sequence, documentId);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return new ArrayBuffer(0);
    }),
    close: vi.fn(async () => {}),
  };
}

let root: Root;
let active = false;
const node = document.createElement("canvas");
const canvas = { current: node };
function View(options: Omit<Options, "canvas" | "enabled">) {
  active = useBrowserFrameStream({ ...options, canvas, enabled: true });
  return null;
}
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 10, height: 10, close: () => {} }));
  vi.spyOn(node, "getContext").mockReturnValue({ drawImage: () => {} } as never);
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("shows the only frame of a new page once the page state arrives", async () => {
  let known = "old";
  const painted = vi.fn();
  await act(async () =>
    root.render(
      createElement(View, {
        open: async () => viewer(1, "new"),
        prepare: async (frame) => frame.documentId === known,
        current: (frame) => frame.documentId === known,
        painted,
      }),
    ),
  );
  await advance(200);
  expect(painted).not.toHaveBeenCalled();
  known = "new";
  await advance(500);
  expect(painted).toHaveBeenCalledOnce();
  expect(active).toBe(true);
});

it("reopens the stream after a first attempt that failed", async () => {
  const open = vi
    .fn<Options["open"]>()
    .mockRejectedValueOnce(new Error("Browser stream unavailable"))
    .mockImplementation(async () => viewer(1, "page"));
  const painted = vi.fn();
  await act(async () =>
    root.render(
      createElement(View, { open, prepare: async () => true, current: () => true, painted }),
    ),
  );
  expect(active).toBe(false);
  await advance(300);
  expect(open).toHaveBeenCalledTimes(2);
  expect(painted).toHaveBeenCalledOnce();
  expect(active).toBe(true);
});
