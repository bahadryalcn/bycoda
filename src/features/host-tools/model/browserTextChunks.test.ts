import { describe, expect, it } from "vitest";
import {
  BROWSER_INPUT_QUEUE_LIMIT,
  BROWSER_INPUT_TEXT_LIMIT,
  browserTextBatch,
  browserTextChunks,
} from "./browserTextChunks";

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

describe("browserTextBatch", () => {
  const fullQueue = "a".repeat(BROWSER_INPUT_QUEUE_LIMIT * BROWSER_INPUT_TEXT_LIMIT);

  it("queues a paste that fits the free slots whole", () => {
    expect(browserTextBatch(fullQueue, BROWSER_INPUT_QUEUE_LIMIT)?.join("")).toBe(fullQueue);
  });

  it("refuses the whole paste instead of a truncated part when it does not fit", () => {
    expect(browserTextBatch(`${fullQueue}a`, BROWSER_INPUT_QUEUE_LIMIT)).toBeUndefined();
    expect(browserTextBatch("a".repeat(BROWSER_INPUT_TEXT_LIMIT + 1), 1)).toBeUndefined();
    expect(browserTextBatch("short", 0)).toBeUndefined();
  });
});
