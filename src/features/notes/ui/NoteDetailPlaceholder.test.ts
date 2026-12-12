// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoteDetailPlaceholder, SessionNotePlaceholder } from "./NoteDetailPlaceholder";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

function render(element: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  return { container, unmount: () => act(() => root.unmount()) };
}

it("lays the library note placeholder out with the loaded editor's responsive classes", () => {
  const view = render(createElement(NoteDetailPlaceholder));
  for (const part of [
    ".note-detail-content",
    ".note-detail-titlerow .note-detail-actions",
    ".note-detail-meta .note-detail-tags",
    ".note-editor-pane[data-document] .note-pane-content",
  ]) {
    expect(view.container.querySelector(part), part).not.toBeNull();
  }
  view.unmount();
});

it("sketches the session dock's note editor, not a list", () => {
  const view = render(createElement(SessionNotePlaceholder));
  expect(view.container.querySelector(".session-note-meta")).not.toBeNull();
  expect(view.container.querySelector(".session-note-document .note-pane-content")).not.toBeNull();
  view.unmount();
});
