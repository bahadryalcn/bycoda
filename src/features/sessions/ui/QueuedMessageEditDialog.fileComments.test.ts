// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueuedMessageEditDialog } from "./QueuedMessageEditDialog";
import { beginParentInputClosure } from "../data/parentInputClosure";
import { visibleSessionTestText } from "./sessionUiTestText";
import {
  extractChatCitations,
  withChatCitations,
  type ComposerCitation,
} from "../model/chatCitation";
import { CITATION_CLIPBOARD_TYPE } from "../model/citationTokens";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const comment: ComposerCitation = {
  version: 1,
  id: "f1",
  text: "const a = 1;",
  comment: "rename this",
  file: { path: "src/a.ts", line: 3, kind: "add" },
};
const quote: ComposerCitation = {
  version: 1,
  id: "m1",
  sessionId: "s1",
  blockId: "b1",
  text: "quoted line",
  sourceText: "quoted line",
  occurrence: 0,
  comment: "",
};

const result: ComposerCitation = {
  version: 1,
  id: "t1",
  text: "1 failed",
  comment: "",
  terminal: {
    command: "pnpm test",
    cwd: "/work/shop",
    shell: "bash",
    exitCode: 1,
    truncated: false,
  },
};

async function open(text: string, citations: ComposerCitation[]) {
  const onSave = vi.fn();
  await act(async () =>
    root.render(
      createElement(QueuedMessageEditDialog, {
        message: { id: "q", text: withChatCitations(text, citations), attachments: [] },
        canAttach: true,
        onSave,
        onRemove: vi.fn(),
        onCancel: vi.fn(),
      }),
    ),
  );
  const field = document.body.querySelector("textarea")!;
  const save = () =>
    act(async () =>
      [...document.body.querySelectorAll("button")]
        .find((b) => visibleSessionTestText(b) === "Save")!
        .click(),
    );
  return { field, onSave, save };
}

/** A user edit: `beforeinput` records the value, then the field changes and reports `input`. */
async function userEdit(field: HTMLTextAreaElement, text: string) {
  await act(async () => {
    field.dispatchEvent(new Event("beforeinput", { bubbles: true, cancelable: true }));
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(field, text);
    field.setSelectionRange(text.length, text.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function clipboardEvent(type: string, data: Map<string, string>) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (key: string) => data.get(key) ?? "",
      setData: (key: string, value: string) => void data.set(key, value),
      files: [],
      items: [],
      types: [],
    },
  });
  return event;
}

describe("QueuedMessageEditDialog file comments", () => {
  it("drops a file comment when an edit removes its last token", async () => {
    const { field, save, onSave } = await open("fix [quote1] please", [comment]);
    await userEdit(field, "fix  please");
    await save();
    expect(onSave).toHaveBeenCalledWith("fix  please", []);
  });

  it("keeps a terminal result through an edit and drops it with its last token", async () => {
    const { field, save, onSave } = await open("why [quote1]", [result]);
    expect(document.body.textContent).toContain("pnpm test");
    await userEdit(field, "why [quote1] now");
    await save();
    expect(onSave).toHaveBeenLastCalledWith(withChatCitations("why [quote1] now", [result]), []);
    await userEdit(field, "why now");
    await save();
    expect(onSave).toHaveBeenLastCalledWith("why now", []);
  });

  it("renumbers the remaining tokens when a comment is dropped", async () => {
    const { field, save, onSave } = await open("a [quote1] b [quote2]", [comment, quote]);
    await userEdit(field, "a  b [quote2]");
    await save();
    expect(onSave).toHaveBeenCalledWith(withChatCitations("a  b [quote1]", [quote]), []);
  });

  it("binds restored tokens to their own comments after an undo", async () => {
    const second = { ...comment, id: "second", comment: "second" };
    const text = "a [quote1] b [quote2]";
    const { field, save, onSave } = await open(text, [comment, second]);
    await userEdit(field, "a  b [quote2]");
    await userEdit(field, "a  b [quote2]!");
    await userEdit(field, `${text}!`);
    await save();
    expect(onSave).toHaveBeenCalledWith(withChatCitations(`${text}!`, [comment, second]), []);
  });

  it("keeps a message quote when its token is deleted", async () => {
    const { field, save, onSave } = await open("see [quote1]", [quote]);
    await userEdit(field, "see ");
    await save();
    expect(onSave).toHaveBeenCalledWith(withChatCitations("see ", [quote]), []);
  });

  it("does not drop a comment on a programmatic text change", async () => {
    const { field, save, onSave } = await open("fix [quote1]", [comment]);
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(field, "fix ");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await save();
    expect(onSave).toHaveBeenCalledWith(withChatCitations("fix ", [comment]), []);
  });

  it("cuts a comment token with its snapshot and pastes it back whole", async () => {
    const { field, save, onSave } = await open("fix [quote1] end", [comment]);
    const clipboard = new Map<string, string>();
    act(() => field.setSelectionRange(4, 12));
    await act(async () => void field.dispatchEvent(clipboardEvent("cut", clipboard)));
    expect(field.value).toBe("fix  end");
    expect(clipboard.get("text/plain")).toBe("a.ts L3");
    expect(clipboard.get(CITATION_CLIPBOARD_TYPE)).toBeTruthy();
    act(() => field.setSelectionRange(8, 8));
    await act(async () => void field.dispatchEvent(clipboardEvent("paste", clipboard)));
    expect(field.value).toBe("fix  end [quote2]");
    await save();
    const [text] = onSave.mock.calls[0];
    const saved = extractChatCitations(text);
    expect(saved.text).toBe("fix  end [quote1]");
    expect(saved.citations).toMatchObject([{ comment: "rename this", file: comment.file }]);
  });

  it("explains a temporary session checkpoint on citation controls and keeps the draft", async () => {
    const parentSessionId = "queued-edit-checkpoint";
    await act(async () =>
      root.render(
        createElement(QueuedMessageEditDialog, {
          parentSessionId,
          message: { id: "q", text: withChatCitations("fix [quote1]", [comment]), attachments: [] },
          canAttach: true,
          onSave: vi.fn(),
          onRemove: vi.fn(),
          onCancel: vi.fn(),
        }),
      ),
    );
    const field = document.body.querySelector("textarea")!;
    await userEdit(field, "fix [quote1] draft");
    let closure!: ReturnType<typeof beginParentInputClosure>;
    await act(async () => {
      closure = beginParentInputClosure(parentSessionId, { owner: {}, timeoutMs: 5_000 });
    });
    try {
      const disabledButtons = [
        ...document.body.querySelectorAll<HTMLButtonElement>('button[aria-disabled="true"]'),
      ];
      const citationControls = disabledButtons.filter((button) => {
        const label = button.getAttribute("aria-label") ?? "";
        return (
          label.includes("Remove") ||
          label.includes("comment") ||
          label.includes("quote") ||
          label.includes("Edit")
        );
      });
      expect(citationControls.length).toBeGreaterThan(0);
      for (const control of citationControls) {
        expect(control.getAttribute("aria-description")).toBe(
          "Preparing session checkpoint. Your draft is kept.",
        );
      }
      expect(
        disabledButtons.some((button) =>
          button.getAttribute("aria-description")?.includes("no longer available"),
        ),
      ).toBe(false);
      expect(field.value).toBe("fix [quote1] draft");
    } finally {
      await act(async () => {
        closure.release();
      });
    }
  });
});
