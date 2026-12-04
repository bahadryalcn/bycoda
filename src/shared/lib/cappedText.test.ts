import { expect, it } from "vitest";
import { keepHeadAndTail, trimAndCapText } from "./cappedText";
it("preserves the empty string, trim, exact limit and ellipsis policy", () => {
  expect(trimAndCapText("  ", 8000)).toBe("");
  expect(trimAndCapText(" x ", 8000)).toBe("x");
  expect(trimAndCapText("a".repeat(8000), 8000)).toBe("a".repeat(8000));
  expect(trimAndCapText("a".repeat(8001), 8000)).toBe("a".repeat(8000) + "\n…");
});

it("never splits a surrogate pair or grapheme cluster at the limit", () => {
  const capped = trimAndCapText("x".repeat(7999) + "🚀tail", 8000);
  expect(capped).toBe("x".repeat(7999) + "\n…");
  expect(capped.isWellFormed()).toBe(true);
  const headTail = keepHeadAndTail(capped, 8000, (omitted) => `\n…(${omitted})…\n`);
  expect(headTail.isWellFormed()).toBe(true);
});
