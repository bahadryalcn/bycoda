// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MESSAGE_AUTHORS } from "../model/messageAuthors.test-support";
import { MessageQueue } from "./MessageQueue";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (author?: (typeof MESSAGE_AUTHORS)[number]) =>
  act(async () =>
    root.render(
      createElement(MessageQueue, {
        messages: [{ id: "row", text: "Check the shop", attachments: [], author }],
        status: "paused",
        canAttach: true,
      }),
    ),
  );
const button = (label: string) => container.querySelector(`button[aria-label="${label}"]`);

const listed = MESSAGE_AUTHORS.filter((author) => author.kind !== "delegation");
it.each(listed.map((author) => [author.kind, author] as const))(
  "names the author of a queued row from %s and offers no edit",
  async (kind, author) => {
    await show(author);
    expect(container.textContent).toContain("Check the shop");
    expect(container.textContent).toContain(kind === "subagent" ? "Message for" : "wrote");
    expect(button("Edit queued message")).toBeNull();
    expect(button("Remove queued message")).not.toBeNull();
  },
);

it("keeps the owner's row editable without an author", async () => {
  await show();
  expect(container.textContent).not.toContain("wrote");
  expect(button("Edit queued message")).not.toBeNull();
});
