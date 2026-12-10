import { visibleSessionTestText } from "./sessionUiTestText";
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueuedMessageEditDialog } from "./QueuedMessageEditDialog";
import type { Attachment, QueuedMessage } from "../model/session";
import * as attachmentApi from "../model/attachments";
import { attachmentDraftTokens, attachmentTokens } from "../model/attachmentTokens";
import { withChatCitations } from "../model/chatCitation";
import { copyMessage } from "../../../platform/tauri/clipboard";

vi.mock(import("../../../platform/tauri/clipboard"), async (original) => ({
  ...(await original()),
  copyMessage: vi.fn().mockResolvedValue(undefined),
}));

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

const message: QueuedMessage = {
  id: "q1",
  text: "look at [image1]",
  attachments: [
    { id: "a", name: "shot.png", mimeType: "image/png", kind: "image", size: 1, data: "AA==" },
  ],
};

async function open(props: Partial<Parameters<typeof QueuedMessageEditDialog>[0]> = {}) {
  const handlers = { onSave: vi.fn(), onRemove: vi.fn(), onCancel: vi.fn() };
  await act(async () =>
    root.render(
      createElement(QueuedMessageEditDialog, {
        message,
        canAttach: true,
        ...handlers,
        ...props,
      }),
    ),
  );
  const field = document.body.querySelector("textarea")!;
  const button = (label: string) =>
    [...document.body.querySelectorAll("button")].find((b) => visibleSessionTestText(b) === label)!;
  return { ...handlers, field, button };
}

async function typeInto(field: HTMLTextAreaElement, text: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(field, text);
    field.setSelectionRange(text.length, text.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseUpload() {
  await act(async () =>
    document.body.querySelector<HTMLButtonElement>('[aria-label="Upload file"]')!.click(),
  );
}

describe("QueuedMessageEditDialog", () => {
  it("saves the draft with just the targeted mention removed", async () => {
    const { field, button, onSave } = await open({
      message: { id: "mentions", text: "@notes:plan @crews:planner ", attachments: [] },
    });
    field.setSelectionRange(field.value.length, field.value.length);
    act(() =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Backspace",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(field.value).toBe("@notes:plan ");
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenCalledWith("@notes:plan ", []);
  });
  it("shows a queued quote as a chip and keeps it through Save", async () => {
    const citation = {
      version: 1 as const,
      id: "c1",
      sessionId: "s1",
      blockId: "b1",
      text: "quoted line",
      sourceText: "quoted line",
      occurrence: 0,
      comment: "",
    };
    const { field, button, onSave } = await open({
      message: {
        id: "quoted",
        text: withChatCitations("see [quote1]", [citation]),
        attachments: [],
      },
    });
    expect(field.value).toBe("see [quote1]");
    await typeInto(field, "read [quote1]");
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenCalledWith(withChatCitations("read [quote1]", [citation]), []);
  });
  it("snaps selections around attached references", async () => {
    const { field } = await open();
    act(() => field.setSelectionRange(10, 10));
    expect([field.selectionStart, field.selectionEnd]).toEqual([8, 8]);
    act(() => field.setSelectionRange(9, 13));
    expect([field.selectionStart, field.selectionEnd]).toEqual([8, field.value.length]);
  });
  it("copies attached selections and restores the file when a cut is undone", async () => {
    const { field, button, onSave } = await open();
    const original = field.value;
    field.setSelectionRange(8, original.length);
    await act(async () =>
      field.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true })),
    );
    expect(copyMessage).toHaveBeenLastCalledWith(
      attachmentTokens(message.attachments)[0],
      message.attachments,
    );
    expect(field.value).toBe(original);
    await act(async () =>
      field.dispatchEvent(new Event("cut", { bubbles: true, cancelable: true })),
    );
    expect(field.value).toBe("look at ");
    await act(async () =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "z",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(field.value).toBe(original);
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenLastCalledWith(message.text, message.attachments);
  });

  it("keeps the draft and attachments after a refused save", async () => {
    const onSave = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const { field, button } = await open({ onSave });
    await typeInto(field, "edited [image1]");
    await act(async () => button("Save").click());
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not save changes.",
    );
    expect(field.value).toBe("edited [image1]");
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenLastCalledWith("edited [image1]", message.attachments);
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps a rejected queue edit available for correction and retry", async () => {
    const onSave = vi.fn().mockImplementationOnce(() => {
      throw new Error("Remote queue is full");
    });
    const { field, button } = await open({ onSave });
    await typeInto(field, "oversized draft [image1]");
    await act(async () => button("Save").click());
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not save changes.",
    );
    // A short plain reason reads as the alert body; Details is only for long or technical text.
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "Remote queue is full",
    );
    expect(
      [...document.body.querySelectorAll("button")].some((b) => b.textContent === "Details"),
    ).toBe(false);
    expect(field.value).toBe("oversized draft [image1]");
    await typeInto(field, "smaller draft [image1]");
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenLastCalledWith("smaller draft [image1]", message.attachments);
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });
  it("releases attachments that finish loading after the editor closes", async () => {
    let finish!: (files: Attachment[]) => void;
    vi.spyOn(attachmentApi, "pickAttachments").mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const { button } = await open();
    await chooseUpload();
    expect(button("Save").getAttribute("aria-disabled") === "true").toBe(true);
    await act(async () => root.render(null));
    await act(async () =>
      finish([{ ...message.attachments[0], id: "late", previewUrl: "blob:late" }]),
    );
    expect(revoke).toHaveBeenCalledWith("blob:late");
  });

  it("keeps both attachment batches that finish before React renders again", async () => {
    const finishes: Array<(files: Attachment[]) => void> = [];
    vi.spyOn(attachmentApi, "pickAttachments").mockImplementation(
      () =>
        new Promise((resolve) => {
          finishes.push(resolve);
        }),
    );
    const { button, onSave } = await open({
      message: { id: "empty", text: "Inspect", attachments: [] },
    });
    await chooseUpload();
    await chooseUpload();
    expect(button("Save").getAttribute("aria-disabled") === "true").toBe(true);
    await act(async () => {
      finishes[0]([{ ...message.attachments[0], id: "first", name: "one.png" }]);
      finishes[1]([{ ...message.attachments[0], id: "second", name: "two.png" }]);
    });
    act(() => button("Save").click());
    expect(onSave.mock.calls[0][1].map((file: Attachment) => file.id)).toEqual(["first", "second"]);
    expect(onSave.mock.calls[0][0]).toContain("[Image 2 · 1 B]");
  });
  it("starts with the full text and its attachment chips", async () => {
    const { field } = await open();
    expect(field.value).toBe("look at [Image 1 · shot.png · 1 B]");
    expect(document.body.querySelector('[aria-label="Remove shot.png"]')).not.toBeNull();
  });

  it("skips writes at capacity and can replace a selected reference in the full draft", async () => {
    const files = Array.from({ length: attachmentApi.MAX_ATTACHMENTS }, (_, i) => ({
      ...message.attachments[0],
      id: String(i),
      name: `seed-${i}.png`,
    }));
    const tokens = attachmentDraftTokens(files);
    const invoke = vi.fn(async (_command: string, args: { name: string }) => "/saved/" + args.name);
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    const { field, button, onSave } = await open({
      message: { id: "full", text: tokens.join(" "), attachments: files },
    });
    const pasteFiles = () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: () => "",
          files: ["one.txt", "two.txt"].map((name) => new File(["a"], name)),
        },
      });
      field.dispatchEvent(event);
    };
    field.setSelectionRange(field.value.length, field.value.length);
    await act(async () => pasteFiles());
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "write_attachment")).toHaveLength(0);
    expect(document.body.textContent).toContain("0 of 2");
    field.setSelectionRange(0, tokens[0].length);
    await act(async () => {
      pasteFiles();
      await vi.waitFor(() =>
        expect(invoke.mock.calls.filter(([cmd]) => cmd === "write_attachment")).toHaveLength(1),
      );
    });
    await act(async () => button("Save").click());
    expect(onSave.mock.calls[0][1].map((file: Attachment) => file.name)).toEqual([
      ...files.slice(1).map((file) => file.name),
      "one.txt",
    ]);
  });

  it.each([false, true])(
    "pastes copied prose with a single image reference (inline: %s)",
    async (inline) => {
      const file = message.attachments[0];
      vi.spyOn(attachmentApi, "attachmentsFromFiles").mockResolvedValue([file]);
      const { field, button, onSave } = await open({
        message: { id: "empty", text: "Before replace after", attachments: [] },
      });
      field.setSelectionRange(7, 14);
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? (inline
                  ? '<pre data-bycoda-reference-text="[Image: Attachment; ref=clipboard-0] See image"></pre>'
                  : "") + '<img data-bycoda-file="shot.png" src="data:image/png;base64,AA==">'
              : "[image1] See image",
        },
      });
      await act(async () => field.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      await act(async () => button("Save").click());
      expect(onSave).toHaveBeenCalledWith(
        inline
          ? "Before [Image 1 · 1 B] See image after"
          : "Before See image [Image 1 · 1 B] after",
        [file],
      );
    },
  );

  it("keeps pasted text with images, marks the missing one and saves the other in place", async () => {
    const file: Attachment = {
      id: "two",
      name: "two.png",
      mimeType: "image/png",
      size: 1,
      kind: "image",
      path: "/test/two.png",
    };
    vi.spyOn(attachmentApi, "attachmentsFromFiles").mockResolvedValue([file]);
    const { field, button, onSave } = await open({
      message: { id: "images", text: "Before replace after", attachments: [] },
    });
    field.setSelectionRange(7, 14);
    const prose = "Shop notes. ".repeat(900);
    const text = `![one.png](app://clipboard/image/a) ${prose}![two.png](app://clipboard/image/b)`;
    const marked = `Before [Image not attached: one.png] ${prose}[Image not attached: two.png] after`;
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: (type: string) => (type === "text/plain" ? text : ""),
        files: [new File(["a"], "two.png", { type: "image/png" })],
        items: [],
      },
    });
    await act(async () => field.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(document.body.textContent).toContain("These images were not attached: one.png.");
    const placed = field.value;
    expect(placed).not.toBe(marked);
    const key = (shiftKey: boolean) =>
      act(async () =>
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "z",
            ctrlKey: true,
            shiftKey,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
    // Undo takes the token and its file back together, and the text still names the image.
    await key(false);
    expect(field.value).toBe(marked);
    await key(true);
    expect(field.value).toBe(placed);
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenCalledWith(
      `Before [Image not attached: one.png] ${prose}${attachmentTokens([file])[0]} after`,
      [file],
    );
  });

  it.each([true, false])(
    "keeps a deleted image out of the next paste's place (first read first: %s)",
    async (firstFirst) => {
      const reads = ["one", "two"].map((id) => ({
        file: {
          id,
          name: "image.png",
          mimeType: "image/png",
          size: 1,
          kind: "image",
          path: `/test/${id}.png`,
        } satisfies Attachment,
        done: Promise.withResolvers<Attachment[]>(),
      }));
      vi.spyOn(attachmentApi, "attachmentsFromFiles")
        .mockReturnValueOnce(reads[0].done.promise)
        .mockReturnValueOnce(reads[1].done.promise);
      const { field, button, onSave } = await open({
        message: { id: "markers", text: "See", attachments: [] },
      });
      for (const url of ["app://1", "app://2"]) {
        field.setSelectionRange(0, field.value.length);
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", {
          value: {
            getData: (type: string) => (type === "text/plain" ? `![image.png](${url}) end` : ""),
            files: [new File(["a"], "image.png", { type: "image/png" })],
            items: [],
          },
        });
        await act(async () => field.dispatchEvent(event));
      }
      expect(field.value).toBe("[Image not attached: image.png (2)] end");
      for (const { file, done } of firstFirst ? reads : reads.toReversed())
        await act(async () => done.resolve([file]));
      await act(async () => button("Save").click());
      expect(onSave).toHaveBeenCalledWith(`${attachmentTokens([reads[1].file])[0]} end`, [
        reads[1].file,
      ]);
    },
  );

  it("stops dropped text that is too long", async () => {
    const { field } = await open({ message: { id: "drop", text: "See", attachments: [] } });
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["text/plain"], files: [], getData: () => "x".repeat(1_000_001) },
    });
    await act(async () => field.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(field.value).toBe("See");
    expect(document.body.textContent).toContain("This text is too long to paste");
  });

  it("saves text too long for a message as a file", async () => {
    const file: Attachment = {
      id: "pasted",
      name: "Pasted text.txt",
      mimeType: "text/plain",
      size: 9000,
      kind: "file",
      path: "/test/pasted.txt",
    };
    vi.spyOn(attachmentApi, "attachmentsFromFiles").mockResolvedValue([file]);
    const { field, button, onSave } = await open({
      message: { id: "long-images", text: "See", attachments: [] },
    });
    field.setSelectionRange(3, 3);
    // An image link in code is text. Text with images never becomes a file.
    const text = `\`![one.png](app://1)\` ${"Shop notes. ".repeat(22_000)}`;
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: (type: string) => (type === "text/plain" ? text : ""),
        files: [],
        items: [],
      },
    });
    await act(async () => field.dispatchEvent(event));
    await act(async () =>
      vi.waitFor(() => expect(field.value).not.toContain("[Text not attached")),
    );
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenCalledWith(`See ${attachmentTokens([file])[0]}`, [file]);
  });

  it.each([
    ["with an image link in code", `\`![one.png](app://1)\` ${"Shop notes. ".repeat(22_000)}`],
    ["without images", "Shop notes. ".repeat(900)],
  ])("keeps long text %s in the message when its file cannot be saved", async (_case, text) => {
    vi.spyOn(attachmentApi, "attachmentsFromFiles").mockRejectedValue(new Error("disk full"));
    const { field, button, onSave } = await open({
      message: { id: "long-failed", text: "See end", attachments: [] },
    });
    field.setSelectionRange(4, 4);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: (type: string) => (type === "text/plain" ? text : ""),
        files: [],
        items: [],
      },
    });
    await act(async () => field.dispatchEvent(event));
    await act(async () =>
      vi.waitFor(() => expect(document.body.textContent).toContain("so it stays in the message.")),
    );
    expect(document.body.textContent).toContain("disk full");
    expect(field.value.startsWith("See ")).toBe(true);
    expect(field.value).toContain("Shop notes. ".repeat(900));
    expect(field.value).not.toContain("Text not attached");
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenCalledWith(
      expect.stringContaining("Shop notes. ".repeat(900).trim()),
      [],
    );
  });

  it.each(["", "![one.png](app://1) "])(
    "stops a paste that is too long and keeps the message: %j",
    async (start) => {
      const read = vi.spyOn(attachmentApi, "attachmentsFromFiles");
      const { field } = await open({
        canAttach: false,
        message: { id: "too-long", text: "See end", attachments: [] },
      });
      field.setSelectionRange(4, 7);
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? start + "x".repeat(1_000_001) : ""),
          files: [],
          items: [],
        },
      });
      await act(async () => field.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      expect(field.value).toBe("See end");
      expect([field.selectionStart, field.selectionEnd]).toEqual([4, 7]);
      expect(document.body.textContent).toContain("files can't be attached here");
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("replaces a long plain paste with a saved text attachment", async () => {
    const file: Attachment = {
      id: "pasted",
      name: "Pasted text.txt",
      mimeType: "text/plain",
      size: 9000,
      kind: "file",
      path: "/test/pasted.txt",
    };
    vi.spyOn(attachmentApi, "attachmentsFromFiles").mockResolvedValue([file]);
    const { field, button, onSave } = await open({
      message: { id: "plain", text: "Before replace after", attachments: [] },
    });
    field.setSelectionRange(7, 14);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: (type: string) => (type === "text/plain" ? "a".repeat(9000) : "") },
    });
    await act(async () => {
      field.dispatchEvent(event);
      expect(field.value).toBe("Before replace after");
    });
    expect(event.defaultPrevented).toBe(true);
    expect(field.value).toMatch(/^Before \[.+\] after$/);
    await act(async () => button("Save").click());
    expect(onSave).toHaveBeenCalledWith(expect.stringMatching(/^Before \[.+\] after$/), [file]);
  });

  it("removing a chip removes its token", async () => {
    const { field, button, onSave } = await open();
    await act(async () =>
      document.body.querySelector<HTMLButtonElement>('[aria-label="Remove shot.png"]')!.click(),
    );
    expect(field.value).toBe("look at");
    act(() => button("Save").click());
    expect(onSave).toHaveBeenCalledWith("look at", []);
  });

  it("saves with Ctrl+Enter and leaves plain Enter to the text", async () => {
    const { field, onSave } = await open();
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    act(() => {
      field.dispatchEvent(enter);
    });
    expect(enter.defaultPrevented).toBe(false);
    expect(onSave).not.toHaveBeenCalled();

    act(() => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(onSave).toHaveBeenCalledWith("look at [image1]", message.attachments);
  });

  it("cannot save an empty message and offers to remove it instead", async () => {
    const { field, button, onSave, onRemove } = await open({
      message: { id: "q1", text: "hi", attachments: [] },
    });
    await typeInto(field, "  ");
    expect(button("Save").getAttribute("aria-disabled") === "true").toBe(true);
    act(() => button("Remove from queue").click());
    expect(onRemove).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("asks before discarding changes, and cancels at once when nothing changed", async () => {
    const clean = await open();
    act(() => clean.button("Cancel").click());
    expect(clean.onCancel).toHaveBeenCalledTimes(1);

    const dirty = await open({ message: { id: "q2", text: "a", attachments: [] } });
    await typeInto(dirty.field, "ab");
    act(() => dirty.button("Cancel").click());
    expect(dirty.onCancel).not.toHaveBeenCalled();
    act(() => dirty.button("Discard").click());
    expect(dirty.onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("QueuedMessageEditDialog file drop feedback", () => {
  const fileDrag = (target: Element, type: string, items = 2) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      clientX: { value: 40 },
      clientY: { value: 40 },
      dataTransfer: {
        value: {
          types: ["Files"],
          files: [],
          items: Array.from({ length: items }, () => ({ kind: "file", type: "image/png" })),
          dropEffect: "none",
        },
      },
    });
    target.dispatchEvent(event);
    return event as Event & { dataTransfer: { dropEffect: string } };
  };
  const badge = () => document.querySelector(".pointer-drop-hint")?.textContent ?? null;
  const mark = () => document.querySelector("[data-drop-indicator]");

  it("marks the editor and says how many files will be attached", async () => {
    const view = await open();
    const body = view.field.closest(".flex-col")!;
    const event = fileDrag(body, "dragover");
    expect(badge()).toBe("Attach 2 files");
    expect(mark()?.getAttribute("data-drop-indicator")).toBe("inside");
    expect(mark()?.contains(view.field)).toBe(true);
    expect(event.dataTransfer.dropEffect).toBe("copy");
    expect(document.querySelectorAll(".pointer-drop-hint")).toHaveLength(1);
    act(() => void fileDrag(body, "dragleave"));
    expect(badge()).toBeNull();
    expect(mark()).toBeNull();
  });

  it("names the reason when the provider cannot take attachments", async () => {
    const view = await open({ canAttach: false });
    const event = fileDrag(view.field.closest(".flex-col")!, "dragover", 1);
    expect(badge()).toBe("This provider does not support attachments");
    expect(mark()?.getAttribute("data-drop-indicator")).toBe("blocked");
    expect(event.dataTransfer.dropEffect).toBe("none");
  });

  // Escape belongs to the modal (it closes or asks to discard); an Escape that cancels the
  // drag itself reaches the editor as dragleave.
  it("ends the feedback on blur, drag end, drop and unmount", async () => {
    const view = await open();
    const body = view.field.closest(".flex-col")!;
    for (const end of [
      () => window.dispatchEvent(new Event("blur")),
      () => window.dispatchEvent(new Event("dragend")),
      () => void fileDrag(body, "drop"),
    ]) {
      act(() => void fileDrag(body, "dragover"));
      expect(badge()).not.toBeNull();
      act(end);
      expect(badge()).toBeNull();
      expect(mark()).toBeNull();
    }
    act(() => void fileDrag(body, "dragover"));
    act(() => root.unmount());
    expect(badge()).toBeNull();
    root = createRoot(container);
  });
});
