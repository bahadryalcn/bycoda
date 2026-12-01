// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginAttachmentRead } from "../model/attachmentReadCapacity";
import { mergeAttachments } from "../model/attachments";
import { pastedImageText } from "../model/pastedImages";
import { pendingPasteCount } from "../model/pasteMarkers";
import { capturePastedTextAttachment } from "../model/pastedTextAttachment";
import type { Attachment } from "../model/session";
import {
  type ComposerPasteTarget,
  pasteComposerImages,
  pasteComposerText,
} from "./composerImagePaste";
import type { ComposerFeedback } from "./ComposerNotices";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const LONG = "Shop notes. ".repeat(900);
/** An image link in code is text, so this becomes a file once it is read. */
const TOO_LONG = `\`![one.png](app://1)\` ${"Shop notes. ".repeat(22_000)}`;

function png(name: string) {
  return new File(["png"], name, { type: "image/png" });
}

/** The parts of the Composer that a paste uses. Like there, an added file clears the notice. */
function composer(value = "") {
  const field = document.createElement("textarea");
  document.body.append(field);
  field.value = value;
  field.setSelectionRange(value.length, value.length);
  const pending = new Set<string | symbol>();
  let attachments: Attachment[] = [];
  let feedback: ComposerFeedback = null;
  let flight: Promise<void> | null = null;
  const state = {
    field,
    current: true,
    identity: "one",
    discards: 0,
    sendStops: 0,
    attachments: () => attachments,
    feedback: () => JSON.stringify(feedback),
  };
  const set: ComposerPasteTarget["record"] = (el, _before, after) => {
    el.value = after.text;
    el.setSelectionRange(after.start, after.end);
  };
  const target: ComposerPasteTarget = {
    attachmentsSupported: true,
    field: () => field,
    text: () => field.value,
    attachments: () => attachments,
    replace: (el, before, after) => {
      attachments = after.attachments;
      set(el, before, after);
    },
    record: set,
    publish: () => {},
    addAttachments: (files, notice, place) => {
      attachments = mergeAttachments(attachments, files);
      place(attachments);
      feedback = notice;
    },
    read: (run) => {
      const capacity = beginAttachmentRead(() => attachments, pending);
      const work = run({
        capacity,
        isCurrent: () => state.current,
        apply: (change) => change(),
      }).finally(capacity.finish);
      const joined: Promise<void> = flight ? flight.then(() => work) : work;
      flight = joined;
      void joined.finally(() => {
        if (flight === joined) flight = null;
      });
    },
    pendingReads: () => flight,
    identity: () => state.identity,
    discards: () => state.discards,
    stopWaitingSend: () => state.sendStops++,
    notify: (next) => {
      feedback = typeof next === "function" ? next(feedback) : next;
    },
  };
  const landing = () => ({
    value: field.value,
    start: field.selectionStart,
    end: field.selectionEnd,
  });
  return {
    ...state,
    state,
    pasteImages(plain: string, files: File[] = []) {
      const at = landing();
      const clipboard = {
        getData: (type: string) => (type === "text/plain" ? plain : ""),
        files,
        items: [],
      } as unknown as DataTransfer;
      pasteComposerImages(field, at, pastedImageText(clipboard, at, true)!, target);
    },
    pasteText: (text: string) =>
      pasteComposerText(capturePastedTextAttachment(field, text)!, target),
    settled: async () => {
      await vi.waitFor(() => expect(flight).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 5));
    },
  };
}

beforeEach(() => {
  let saved = 0;
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { name } = args as { name: string };
    if (name.startsWith("bad")) throw new Error("disk full");
    return `/saved/${++saved}/${name}`;
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("keeps another paste that is still read when an image fails, and keeps its notice", async () => {
  const write = Promise.withResolvers<string>();
  vi.mocked(invoke).mockImplementation((_command, args) =>
    (args as { name: string }).name === "bad.png"
      ? Promise.reject(new Error("disk full"))
      : write.promise,
  );
  const draft = composer();
  draft.pasteText(LONG);
  draft.pasteImages("See ![bad.png](app://1)", [png("bad.png")]);
  await vi.waitFor(() => expect(draft.feedback()).toContain("bad.png"));
  expect(draft.state.sendStops).toBe(1);
  expect(draft.attachments()).toEqual([]);
  write.resolve("/saved/text");
  await draft.settled();
  expect(draft.attachments().map(({ name }) => name)).toEqual(["Pasted text.txt"]);
  expect(draft.field.value).toContain("[Image not attached: bad.png]");
  expect(draft.feedback()).toContain("These images were not attached: bad.png.");
  expect(draft.feedback()).toContain("disk full");
});

it("puts long text back and stops Send when its file cannot be saved", async () => {
  vi.mocked(invoke).mockRejectedValue(new Error("disk full"));
  const draft = composer("See");
  draft.pasteImages(TOO_LONG);
  expect(draft.field.value).toBe("See [Text not attached: Pasted text.txt]");
  await draft.settled();
  expect(draft.field.value).toBe(`See ${TOO_LONG}`);
  expect(draft.state.sendStops).toBe(1);
  for (const part of ["stays in the message", "disk full"])
    expect(draft.feedback()).toContain(part);
});

it("keeps long text without images and stops Send when its file cannot be saved", async () => {
  vi.mocked(invoke).mockRejectedValue(new Error("disk full"));
  const draft = composer("See ");
  draft.pasteText(LONG);
  await draft.settled();
  expect(draft.field.value).toBe(`See ${LONG}`);
  expect(draft.attachments()).toEqual([]);
  expect(draft.state.sendStops).toBe(1);
  for (const part of ["stays in the message", "disk full"])
    expect(draft.feedback()).toContain(part);
});

it("keeps the text of a read that no longer applies, but only in its own conversation", async () => {
  for (const identity of ["one", "two"]) {
    const images = composer();
    images.pasteImages(TOO_LONG);
    const text = composer();
    text.pasteText(LONG);
    for (const draft of [images, text]) {
      draft.state.current = false;
      draft.state.identity = identity;
    }
    await images.settled();
    await text.settled();
    expect([...images.attachments(), ...text.attachments()]).toEqual([]);
    expect(images.field.value.includes("Shop notes.")).toBe(identity === "one");
    expect(text.field.value).toBe(identity === "one" ? LONG : "");
  }
});

it("attaches both kinds of long text in place when saving works", async () => {
  const draft = composer();
  draft.pasteText(LONG);
  await draft.settled();
  expect(draft.attachments()).toHaveLength(1);
  expect(draft.feedback()).toBe("null");
  draft.field.value = "See";
  draft.field.setSelectionRange(3, 3);
  draft.pasteImages(TOO_LONG);
  await draft.settled();
  expect(draft.attachments()).toHaveLength(2);
  expect(draft.field.value).not.toContain("not attached");
  expect(draft.feedback()).not.toContain("stays in the message");
  expect(draft.state.sendStops).toBe(0);
});

it("never brings back text from a draft the owner threw away", async () => {
  for (const paste of ["text", "images"] as const) {
    const write = Promise.withResolvers<string>();
    vi.mocked(invoke).mockImplementation(() => write.promise);
    const draft = composer();
    if (paste === "text") draft.pasteText(LONG);
    else draft.pasteImages(TOO_LONG);
    // Cancel edit, and then a new draft in the same conversation.
    draft.state.discards += 1;
    draft.state.current = false;
    draft.field.value = "New draft";
    write.resolve("/saved/text");
    await draft.settled();
    expect(draft.field.value).toBe("New draft");
    expect(draft.attachments()).toEqual([]);
    expect(draft.feedback()).toBe("null");
  }
  expect(pendingPasteCount()).toBe(0);
});

it.each([
  ["text", [0, 1]],
  ["text", [1, 0]],
  ["image", [0, 1]],
  ["image", [1, 0]],
] as const)("keeps a deleted %s out of the next paste's place (%j)", async (kind, order) => {
  const writes: ReturnType<typeof Promise.withResolvers<string>>[] = [];
  vi.mocked(invoke).mockImplementation(() => {
    const write = Promise.withResolvers<string>();
    writes.push(write);
    return write.promise;
  });
  const draft = composer();
  const start = () =>
    kind === "text"
      ? draft.pasteImages(TOO_LONG)
      : draft.pasteImages("See ![image.png](app://1)", [png("image.png")]);
  start();
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  draft.field.value = "";
  start();
  await vi.waitFor(() => expect(writes).toHaveLength(2));
  for (const index of order) {
    writes[index].resolve(`/saved/${index}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await draft.settled();
  expect(draft.attachments().map(({ path }) => path)).toEqual(["/saved/1"]);
  expect(draft.field.value).not.toContain("not attached");
  expect(pendingPasteCount()).toBe(0);
});
