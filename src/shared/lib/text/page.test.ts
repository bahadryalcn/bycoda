import { expect, it } from "vitest";
import { pageText } from "./page";

it("joins to the original text without splitting a character", () => {
  const text = `a😀b${"ğ😀\n".repeat(50)}end`;
  for (const size of [2, 3, 7, 1000]) {
    const pages: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page: ReturnType<typeof pageText> = pageText(text, offset, size);
      expect(page.totalChars).toBe(text.length);
      expect(page.text.isWellFormed?.() ?? true).toBe(true);
      pages.push(page.text);
      offset = page.nextOffset;
    }
    expect(pages.join("")).toBe(text);
  }
  expect(pageText(text, text.length + 5, 10)).toMatchObject({ text: "", nextOffset: null });
});
