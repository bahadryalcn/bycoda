// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NoteStatusBar } from "./NoteStatusBar";

it("shows file, words and the updated age, with no visible created date", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(NoteStatusBar, {
        fileName: "plan.md",
        body: "one two three",
        createdAt: Date.now() - 86_400_000,
        updatedAt: Date.now(),
        saveStatus: "Saved",
      }),
    ),
  );
  expect(container.textContent).toContain("plan.md");
  expect(container.textContent).toContain("3 words");
  expect(container.textContent).toContain("Updated");
  expect(container.textContent).not.toContain("Created");
  expect(container.textContent).toContain("Saved");
  expect(container.querySelector("button")).toBeNull();
  await act(async () => root.unmount());
  container.remove();
});
