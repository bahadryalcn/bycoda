// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { attachmentDraftTokens } from "./attachmentTokens";
import { MAX_ATTACHMENTS } from "./attachments";
import {
  dropLimitNotice,
  MAX_PASTED_DRAFT_CHARS,
  pastedTextFiles,
  pastedTextFilesInDraft,
  pasteLimitNotice,
} from "./pasteLimit";
import type { Attachment } from "./session";

function clipboard(text: string) {
  return {
    getData: (type: string) => (type === "text/plain" ? text : ""),
    files: [],
    items: [],
  } as unknown as DataTransfer;
}

function notice(
  text: string,
  files: Parameters<typeof pasteLimitNotice>[2],
  draft = { value: "", start: 0, end: 0 },
  direct?: string,
) {
  return pasteLimitNotice(clipboard(text), draft, files, direct);
}

const LONG = "x".repeat(MAX_PASTED_DRAFT_CHARS + 1);

it("stops text that cannot become a file, and says what to do instead", () => {
  expect(notice(LONG, "unsupported")).toContain("files can't be attached here");
  expect(notice(LONG, "full")).toContain("Remove a file and paste it again");
  expect(notice(LONG, "never")).toContain("Save it as a file and attach that");
  expect(notice(" ".repeat(LONG.length), "allowed")).toContain("Save it as a file");
});

it("leaves text alone that can become a file or fits", () => {
  expect(notice(LONG, "allowed")).toBeNull();
  expect(notice(LONG.slice(1), "unsupported")).toBeNull();
  expect(notice("", "full", { value: LONG, start: 0, end: 0 })).toBeNull();
});

it("counts the draft without the selection that the paste replaces", () => {
  const value = LONG.slice(1);
  expect(notice("a", "full", { value, start: 5, end: 5 })).not.toBeNull();
  expect(notice("a", "full", { value, start: 5, end: 6 })).toBeNull();
});

it("counts the 20 MB of a file in UTF-8 bytes", () => {
  const characters = 7 * 1024 * 1024;
  expect(notice("€".repeat(characters), "allowed")).toContain("20 MB");
  expect(notice("x".repeat(characters), "allowed")).toBeNull();
  expect(notice("x".repeat(20 * 1024 * 1024 + 1), "full")).toContain("20 MB");
});

it("names why files cannot take the text", () => {
  expect(pastedTextFiles(false, true)).toBe("unsupported");
  expect(pastedTextFiles(true, true)).toBe("full");
  expect(pastedTextFiles(true, false)).toBe("allowed");
});

it("leaves the data of images out, but not data in code", () => {
  const data = `data:image/png;base64,${"A".repeat(1_100_000)}`;
  expect(notice(`See ![photo](${data})`, "unsupported")).toBeNull();
  expect(notice(`![photo](${data}) ${LONG}`, "unsupported")).not.toBeNull();
  expect(notice(`\`![photo](${data})\``, "unsupported")).not.toBeNull();
  const huge = `data:image/png;base64,${"A".repeat(21 * 1024 * 1024)}`;
  expect(notice(`See ![photo](${huge})`, "allowed")).toBeNull();
});

it("counts the files that are left when text with images replaces the selection", () => {
  const files = Array.from({ length: MAX_ATTACHMENTS }, (_, index): Attachment => ({
    id: `file-${index}`,
    name: `${index}.txt`,
    mimeType: "text/plain",
    kind: "file",
    size: 1,
    path: `/shop/${index}.txt`,
  }));
  const value = attachmentDraftTokens(files).join(" ");
  const all = { value, start: 0, end: value.length };
  const inDraft = (text: string, draft: typeof all, supported = true) =>
    pastedTextFilesInDraft(clipboard(text), draft, supported, files);
  expect(inDraft(`![a](b) ${LONG}`, all)).toBe("allowed");
  expect(inDraft(`![a](b) ${LONG}`, { ...all, start: value.length })).toBe("full");
  expect(inDraft(LONG, all)).toBe("full");
  expect(inDraft(`![a](b) ${LONG}`, all, false)).toBe("unsupported");
});

it("stops a copied message or text with comments, which go in as they are", () => {
  const draft = { value: "", start: 0, end: 0 };
  expect(notice("short", "allowed", draft, LONG)).toContain("Save it as a file");
  expect(notice("short", "unsupported", draft, LONG)).toContain("files can't be attached here");
  expect(notice(LONG, "allowed", draft, "short")).toBeNull();
});

it("stops dropped text, but not files or text that moves within the field", () => {
  const field = document.createElement("textarea");
  field.value = LONG;
  field.setSelectionRange(0, 4);
  const drop = (text: string, { ctrlKey = false, types = ["text/plain"] } = {}) =>
    dropLimitNotice(
      {
        ctrlKey,
        altKey: false,
        dataTransfer: { types, getData: () => text } as unknown as DataTransfer,
      },
      field,
      true,
    );
  expect(drop("other")).toContain("Save it as a file");
  expect(drop("xxxx")).toBeNull();
  expect(drop("xxxx", { ctrlKey: true })).not.toBeNull();
  expect(drop("other", { types: ["Files"] })).toBeNull();
});
