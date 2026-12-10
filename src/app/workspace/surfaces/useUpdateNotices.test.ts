// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUpdateNotices, type UpdateNotices } from "./useUpdateNotices";

let container: HTMLDivElement;
let root: Root;
let notices: UpdateNotices;

function Harness() {
  notices = useUpdateNotices();
  return createElement("span", null, notices.whatsNewVersion ?? "closed");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("tracks and trims the what's-new dialog version", () => {
  act(() => root.render(createElement(Harness)));
  expect(container.textContent).toBe("closed");
  expect(notices.whatsNewVersionRef.current).toBeNull();

  act(() => notices.onOpenWhatsNew(" 0.1.23 "));
  expect(container.textContent).toBe("0.1.23");
  expect(notices.whatsNewVersion).toBe("0.1.23");
  expect(notices.whatsNewVersionRef.current).toBe("0.1.23");

  act(() => notices.setWhatsNewVersion(null));
  expect(container.textContent).toBe("closed");
  expect(notices.whatsNewVersionRef.current).toBeNull();
});
