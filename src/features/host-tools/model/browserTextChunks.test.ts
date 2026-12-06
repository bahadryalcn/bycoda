import { describe, expect, it } from "vitest";
import { browserTextChunks } from "./browserTextChunks";

describe("browserTextChunks", () => {
  it("keeps short text whole and drops empty text", () => {
    expect(browserTextChunks("hello", 10)).toEqual(["hello"]);
    expect(browserTextChunks("", 10)).toEqual([]);
  });

  it("splits long text into pieces within the limit that rejoin to the original", () => {
    const text = "abcdefghij".repeat(1000);
    const chunks = browserTextChunks(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 4096)).toBe(true);
    expect(chunks.join("")).toBe(text);
  });

  it("never cuts inside a surrogate pair", () => {
    const text = "😀".repeat(5);
    expect(browserTextChunks(text, 5)).toEqual(["😀😀", "😀😀", "😀"]);
  });
});
