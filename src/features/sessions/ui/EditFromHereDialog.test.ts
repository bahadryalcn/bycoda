// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { EditFromHereDialog } from "./EditFromHereDialog";

afterEach(() => vi.unstubAllGlobals());

async function shown(block: Block) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(EditFromHereDialog, {
        block,
        plan: { files: [] },
        planLoading: false,
        pending: null,
        error: null,
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
      }),
    ),
  );
  const text = document.body.textContent ?? "";
  await act(async () => root.unmount());
  container.remove();
  return text;
}

const block: Block = { id: "u1", role: "user", text: "Check this" };
const noteCard = { id: "n", slug: "hours", title: "Opening hours" };

it("names the cards that do not return, before the rewind", async () => {
  const text = await shown({ ...block, noteCard });
  expect(text).toContain("Your prompt returns to the composer.");
  expect(text).toContain("These do not return to the composer:");
  expect(text).toContain("Opening hours");
});

it("does not promise a prompt when the message has only cards", async () => {
  const text = await shown({ ...block, text: "", noteCard });
  expect(text).toContain("The chat returns to before this message.");
  expect(text).not.toContain("Your prompt returns");
});

it("shows no warning for a message without cards", async () => {
  expect(await shown(block)).not.toContain("These do not return");
});
