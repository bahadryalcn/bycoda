// @vitest-environment happy-dom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadDocx } from "../model/docxClient";
import DocxViewer from "./DocxViewer";

vi.mock("../model/docxClient", () => ({ loadDocx: vi.fn() }));
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(loadDocx).mockImplementation(async (bytes) =>
    Array.from({ length: 201 }, (_, i) => `<p>Document ${bytes[0]} paragraph ${i}</p>`).join(""),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("keeps all sanitized sections through StrictMode replay and cancels progressive insertion on replacement", async () => {
  const first = new Uint8Array([1]);
  await act(async () =>
    root.render(createElement(StrictMode, null, createElement(DocxViewer, { bytes: first }))),
  );
  await vi.waitFor(() => expect(host.textContent).toContain("Document 1 paragraph 200"));
  expect(
    [...host.querySelector(".relative > div > div")!.childNodes].map((node) => node.textContent),
  ).toEqual(Array.from({ length: 201 }, (_, i) => `Document 1 paragraph ${i}`));
  const signals = vi.mocked(loadDocx).mock.calls.map((call) => call[1]);
  expect(signals[0].aborted).toBe(true);
  await act(async () =>
    root.render(
      createElement(StrictMode, null, createElement(DocxViewer, { bytes: new Uint8Array([2]) })),
    ),
  );
  await vi.waitFor(() => expect(host.textContent).toContain("Document 2 paragraph 200"));
  expect(host.textContent).not.toContain("Document 1");
  expect(
    [...host.querySelector(".relative > div > div")!.childNodes].map((node) => node.textContent),
  ).toEqual(Array.from({ length: 201 }, (_, i) => `Document 2 paragraph ${i}`));
  expect(signals.every((signal) => signal.aborted)).toBe(true);
});

it("locks Word by default and preserves unsaved edits when locked again", async () => {
  const onSaveBytes = vi.fn(async () => {});
  const saveState: { current?: { dirty: boolean; saving: boolean; save: () => void } | null } = {};
  const bytes = new Uint8Array([3]);
  const renderDocument = (unlocked?: boolean) =>
    act(async () =>
      root.render(
        createElement(DocxViewer, {
          bytes,
          unlocked,
          onSaveStateChange: (state) => {
            saveState.current = state;
          },
          onSaveBytes,
        }),
      ),
    );
  await renderDocument();
  await vi.waitFor(() => expect(host.textContent).toContain("Document 3 paragraph 0"));
  const page = host.querySelector<HTMLElement>(".relative > div > div")!;
  expect(page.getAttribute("contenteditable")).toBe("false");
  await renderDocument(true);
  expect(page.getAttribute("contenteditable")).toBe("true");
  // No fixed Edit toggle bar exists; Save state is reported cleanly to the header bar.
  expect(
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Edit"),
  ).toBeUndefined();
  expect(saveState.current?.dirty).toBe(false);

  // Editing inline marks the document dirty immediately.
  page.firstChild!.textContent = "Edited paragraph 0";
  await act(async () => {
    page.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(saveState.current?.dirty).toBe(true);
  const save = saveState.current!.save;
  await renderDocument(false);
  expect(page.getAttribute("contenteditable")).toBe("false");
  await act(async () => {
    save();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true }));
  });
  expect(onSaveBytes).not.toHaveBeenCalled();
  await renderDocument(true);
  expect(page.firstChild!.textContent).toBe("Edited paragraph 0");
  expect(saveState.current?.dirty).toBe(true);
});
