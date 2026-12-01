import { expect, it } from "vitest";
import { runInSlices, runNow, scanMarkdown } from "./markdownScan";

function found(text: string) {
  return runNow(scanMarkdown(text)).images.map(({ start, end }) => text.slice(start, end));
}

function code(text: string) {
  return runNow(scanMarkdown(text)).code.map(([start, end]) => text.slice(start, end));
}

it("finds images and their addresses", () => {
  const text = 'See ![a](b.png "title") and ![c][one], ![one][] and ![one].\n\n[one]: <d e.png>';
  expect(runNow(scanMarkdown(text)).images.map(({ alt, url }) => [alt, url])).toEqual([
    ["a", "b.png"],
    ["c", "<d e.png>"],
    ["one", "<d e.png>"],
    ["one", "<d e.png>"],
  ]);
  expect(found("[![a](b)](c) - ![x![y](z)](w)")).toEqual(["![a](b)", "![x![y](z)](w)"]);
  expect(found("![not an image ![a](b)]")).toEqual(["![a](b)"]);
});

it("leaves code, escapes, comments and HTML alone", () => {
  for (const text of [
    "`![a](b)`",
    "`` x ` ![a](b) ``",
    "```md\n![a](b)\n```",
    "~~~\n![a](b)\n```\n![a](b)",
    "> ```\n> ![a](b)",
    "- item\n\n      ![a](b)",
    "    ![a](b)",
    "\\![a](b)",
    "x <!-- ![a](b) -->",
    "<div>\n![a](b)\n</div>",
    '<b title="![a](b)">',
    "![a] and ![a]( and [a](b)",
  ])
    expect(found(text), text).toEqual([]);
});

it("knows where code and lists end", () => {
  expect(found("```\ncode\n```\n![a](b)")).toEqual(["![a](b)"]);
  expect(found("- one\n    - ![a](b)\n\n  ![c](d)")).toEqual(["![a](b)", "![c](d)"]);
  expect(found("> ```\n\n![a](b)")).toEqual(["![a](b)"]);
  expect(found("a `b\n\nc` ![a](b)")).toEqual(["![a](b)"]);
  expect(found("| a | b |\n|---|---|\n| `x | ![a](b) |")).toEqual(["![a](b)"]);
  expect(code("x `a` y\n\n    b\n")).toEqual(["`a`", "    b"]);
});

it("reads hostile text in time that grows with its length", () => {
  // A full parser needs seconds for most of these. Each takes well under 0.2 s here.
  for (const part of [
    "[1,2],",
    "![",
    "[a](",
    "![](\\",
    " ",
    "`` ` ",
    ">",
    "- a\n",
    "[a]:\n",
    "<a ",
  ]) {
    const text = `![a](b)\n${part.repeat(Math.ceil(250_000 / part.length))}`;
    const started = performance.now();
    runNow(scanMarkdown(text));
    expect(performance.now() - started, part).toBeLessThan(3_000);
  }
});

it("gives the same result in slices and lets other work run between them", async () => {
  const text = `![a](b)\n${"- [1,2], `x`\n".repeat(60_000)}`;
  let ran = 0;
  const timer = setInterval(() => ran++, 0);
  const sliced = await runInSlices(scanMarkdown(text));
  clearInterval(timer);
  expect(ran).toBeGreaterThan(0);
  expect(sliced).toEqual(runNow(scanMarkdown(text)));
});
