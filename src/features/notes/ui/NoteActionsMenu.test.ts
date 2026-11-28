// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NoteActionsMenu } from "./NoteActionsMenu";

it("offers copy and delete only, and delegates deletion to the parent", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onDelete = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(NoteActionsMenu, { body: "edited", onDelete })));
  const open = () =>
    act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Note actions"]')!.click(),
    );
  const items = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) =>
      item.textContent?.trim(),
    );
  await open();
  expect(items()).toEqual(["Copy as Markdown", "Delete"]);
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes("Delete"))!
      .click(),
  );
  expect(onDelete).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  container.remove();
});
