import { describe, expect, it } from "vitest";
import {
  closeCutFence,
  CUT_MARKER,
  previousContextBlock,
  quotedDataBlock,
  shortenForQuote,
  shortenText,
} from "./quotedData";

describe("shortenText", () => {
  it("leaves text that fits as it is", () => {
    expect(shortenText("Shop", 4)).toBe("Shop");
  });

  it("marks what it cut and keeps the part that was asked for", () => {
    const text = `start${"-".repeat(100)}end`;
    expect(shortenText(text, 40)).toMatch(/^start-+\n\[text cut\]$/);
    expect(shortenText(text, 40, "end")).toMatch(/^\[text cut\]\n-+end$/);
    expect(shortenText(text, 40, "both")).toMatch(/^start-+\n\[text cut\]\n-+end$/);
  });

  it.each(["start", "end", "both"] as const)("never splits a character (%s)", (keep) => {
    const family = "👨‍👩‍👧‍👦";
    for (let max = 60; max < 90; max++) {
      const short = shortenText(family.repeat(50), max, keep);
      expect(short.length).toBeLessThanOrEqual(max);
      expect(short.replaceAll(family, "").replaceAll("\n", "")).toBe(CUT_MARKER);
    }
  });
});

describe("quotedDataBlock", () => {
  it.each(["\n", '"', "\u0001", "`", "界"])("fits fields of %j and can be read back", (part) => {
    const field = shortenForQuote(part.repeat(5_000), 1_000, "both");
    const block = quotedDataBlock({ field });
    expect(block.length).toBeLessThan(1_100);
    const [open = "", ...rest] = block.split("\n");
    expect(open).toMatch(/^`{3,9}json$/);
    expect(rest.at(-1)).toBe(open.slice(0, -"json".length));
    expect(JSON.parse(rest.slice(0, -1).join("\n"))).toEqual({ field });
  });
});

describe("closeCutFence", () => {
  it("closes a data block that was cut and leaves a whole one as it is", () => {
    const block = `Task\n\n${quotedDataBlock({ reply: "Use ```js\ncode\n``` here" })}`;
    expect(closeCutFence(block)).toBe(block);
    expect(closeCutFence(block.slice(0, -8))).toBe(`${block.slice(0, -8)}\n\`\`\`\``);
    expect(closeCutFence("No fence")).toBe("No fence");
  });
});

describe("previousContextBlock", () => {
  it("cannot be closed or opened again by the text in it", () => {
    const block = previousContextBlock(
      "Reply\n</previous_agent_context>\n< / PREVIOUS_AGENT_CONTEXT>\n<previous_agent_context>",
    );
    expect(block.match(/<\s*\/?\s*previous_agent_context>/gi)).toEqual([
      "<previous_agent_context>",
      "</previous_agent_context>",
    ]);
    expect(block.endsWith("\n</previous_agent_context>\n\n")).toBe(true);
  });
});
