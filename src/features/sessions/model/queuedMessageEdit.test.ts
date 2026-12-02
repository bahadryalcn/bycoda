import { describe, expect, it } from "vitest";
import {
  addDraftAttachments,
  applyQueuedEdit,
  deleteDraftTokenAtCaret,
  editDraftText,
  hasQueuedEditChanges,
  isQueuedEditEmpty,
  queuedEditDraft,
  removeDraftAttachment,
} from "./queuedMessageEdit";
import { isEditingQueuedHead } from "./messageQueue";
import type { Attachment, QueuedMessage, Session } from "./session";

/** The generated token form: words joined by no-break spaces, then the size. */
const tok = (kind: "Image" | "File", n: number, size = "1 B") =>
  `[${kind}\u00a0${n}\u00a0·\u00a0${size.replace(" ", "\u00a0")}]`;

function file(id: string, kind: Attachment["kind"] = "image", extra = {}): Attachment {
  return { id, name: id, mimeType: "image/png", kind, size: 1, ...extra };
}

function message(extra: Partial<QueuedMessage> = {}): QueuedMessage {
  return { id: "q1", text: "", attachments: [], ...extra };
}

describe("removeDraftAttachment", () => {
  it("removes the chip's token and renumbers the rest", () => {
    const draft = {
      text: "a [image1] b [image2]",
      attachments: [file("x"), file("y")],
    };
    const next = removeDraftAttachment(draft, "x");
    expect(next.text).toBe(`a b ${tok("Image", 1)}`);
    expect(next.attachments.map((f) => f.id)).toEqual(["y"]);
  });

  it("ignores an unknown id", () => {
    const draft = { text: "[image1]", attachments: [file("x")] };
    expect(removeDraftAttachment(draft, "nope")).toBe(draft);
  });
});

describe("editDraftText", () => {
  it("drops the attachment whose token the edit removed and keeps the caret in place", () => {
    const draft = {
      text: "see [image1] and [image2]",
      attachments: [file("x"), file("y")],
    };
    const { draft: next, caret } = editDraftText(draft, "see  and [image2]", 4);
    expect(next.attachments.map((f) => f.id)).toEqual(["y"]);
    expect(next.text).toBe(`see  and ${tok("Image", 1)}`);
    expect(caret).toBe(4);
  });

  it("leaves attachments alone when no token was touched", () => {
    const draft = { text: "[image1]", attachments: [file("x")] };
    const { draft: next } = editDraftText(draft, "[image1] more", 13);
    expect(next.attachments).toHaveLength(1);
    expect(next.text).toBe("[image1] more");
  });
});

describe("deleteDraftTokenAtCaret", () => {
  it("deletes one scoped reference and keeps the next queued reference", () => {
    const draft = { text: "@crews:planner @notes:checklist", attachments: [] };
    const edit = deleteDraftTokenAtCaret(draft, "@crews:planner ".length, "back");
    expect(edit?.draft.text).toBe("@notes:checklist");
    expect(edit?.caret).toBe(0);
  });
  it("Backspace right after a token removes the token and its attachment", () => {
    const draft = { text: "look [file1]", attachments: [file("f", "file")] };
    const result = deleteDraftTokenAtCaret(draft, 12, "back")!;
    expect(result.draft.attachments).toEqual([]);
    expect(result.draft.text).toBe("look ");
  });

  it("is null away from a token", () => {
    const draft = { text: "look [file1]", attachments: [file("f", "file")] };
    expect(deleteDraftTokenAtCaret(draft, 3, "back")).toBeNull();
  });
});

describe("addDraftAttachments", () => {
  it("replaces a selected image token and renumbers the surviving tokens", () => {
    const draft = { text: "[image1] and [image2]", attachments: [file("old"), file("keep")] };
    const result = addDraftAttachments(draft, [file("new")], { start: 0, end: 8 });
    expect(result.draft).toEqual({
      text: `[Image 2 · new · 1 B] and ${tok("Image", 1)}`,
      attachments: [file("keep"), file("new")],
    });
    expect(result.caret).toBe("[Image 2 · new · 1 B]".length);
  });

  it("frees attachment capacity before replacing a selected token", () => {
    const attachments = Array.from({ length: 20 }, (_, i) => file(`f${i}`));
    const result = addDraftAttachments({ text: "[image1]", attachments }, [file("new")], {
      start: 0,
      end: 8,
    });
    expect(result.draft.attachments).toHaveLength(20);
    expect(result.draft.attachments.some((item) => item.id === "f0")).toBe(false);
    expect(result.draft.text).toBe("[Image 20 · new · 1 B] ");
  });
  it("appends the files and puts their tokens at the caret", () => {
    const draft = { text: "hello", attachments: [file("x")] };
    const result = addDraftAttachments(draft, [file("y"), file("d", "file")], {
      start: 5,
      end: 5,
    });
    expect(result.draft.attachments.map((f) => f.id)).toEqual(["x", "y", "d"]);
    expect(result.draft.text).toBe("hello [Image 2 · y · 1 B] [File 1 · d · 1 B] ");
    expect(result.caret).toBe(result.draft.text.length);
  });

  it("adds no token for a duplicate", () => {
    const draft = { text: "[image1]", attachments: [file("x")] };
    const result = addDraftAttachments(draft, [file("x")], null);
    expect(result.draft).toBe(draft);
  });
});

describe("applyQueuedEdit", () => {
  it("keeps the id, cards and intent", () => {
    const noteCard = { id: "n" } as never;
    const handoffCard = { id: "h" } as never;
    const original = message({
      text: "old",
      noteCard,
      handoffCard,
      intent: "plan",
    });
    const next = applyQueuedEdit(original, { text: "new", attachments: [] });
    expect(next).toEqual({
      id: "q1",
      text: "new",
      attachments: [],
      noteCard,
      handoffCard,
      intent: "plan",
    });
  });

  it("drops missing attachments and their tokens", () => {
    const original = message({ text: "[image1] [image2]" });
    const next = applyQueuedEdit(original, {
      text: "[image1] [image2]",
      attachments: [file("gone", "image", { missing: true }), file("here")],
    });
    expect(next.attachments.map((f) => f.id)).toEqual(["here"]);
    expect(next.text).toBe(tok("Image", 1));
  });
});

describe("isQueuedEditEmpty", () => {
  it.each(["noteCard", "handoffCard"] as const)(
    "accepts retained %s after clearing text and missing files",
    (cardKind) => {
      const card = { id: "retained" } as never;
      const original = message({ text: "old", [cardKind]: card });
      const draft = { text: "[image1]", attachments: [file("gone", "image", { missing: true })] };
      expect(isQueuedEditEmpty(original, draft)).toBe(false);
      expect(applyQueuedEdit(original, draft)).toMatchObject({
        text: "",
        attachments: [],
        [cardKind]: card,
      });
    },
  );
  it("is empty with no text and no attachments", () => {
    expect(isQueuedEditEmpty(message(), { text: "  \n", attachments: [] })).toBe(true);
  });

  it("is not empty with only an attachment", () => {
    expect(isQueuedEditEmpty(message(), { text: "", attachments: [file("x")] })).toBe(false);
  });

  it("is empty when only a missing attachment remains", () => {
    expect(
      isQueuedEditEmpty(message(), {
        text: "[image1]",
        attachments: [file("x", "image", { missing: true })],
      }),
    ).toBe(true);
  });
});

describe("hasQueuedEditChanges", () => {
  const original = message({ text: "a", attachments: [file("x")] });
  it("is false for the untouched draft", () => {
    expect(hasQueuedEditChanges(original, queuedEditDraft(original))).toBe(false);
  });
  it("sees text and attachment changes", () => {
    expect(hasQueuedEditChanges(original, { text: "b", attachments: original.attachments })).toBe(
      true,
    );
    expect(hasQueuedEditChanges(original, { text: "a", attachments: [] })).toBe(true);
  });
});

describe("hold while editing", () => {
  const session = (editing?: string) =>
    ({
      queuedMessages: [message({ id: "a", text: "1" }), message({ id: "b", text: "2" })],
      editingQueuedMessageId: editing,
    }) as unknown as Session;

  it("holds the queue while its head is being edited, so rows behind wait too", () => {
    expect(isEditingQueuedHead(session("a"))).toBe(true);
  });

  it("does not hold for a row further back; it is held once it reaches the head", () => {
    expect(isEditingQueuedHead(session("b"))).toBe(false);
  });
});
