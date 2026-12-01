import { expect, it } from "vitest";
import { MAX_PASTED_DRAFT_CHARS, pastedTextFiles, pasteLimitNotice } from "./pasteLimit";

function notice(
  text: string,
  files: Parameters<typeof pasteLimitNotice>[2],
  draft = { value: "", start: 0, end: 0 },
) {
  return pasteLimitNotice({ getData: () => text }, draft, files);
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
