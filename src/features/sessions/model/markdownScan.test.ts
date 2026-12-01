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

it("reads a table line that looks like a list item", () => {
  const row = "`x | ![a](u) | ` y";
  for (const line of ["- | -", ":- | -", "- | - |", "* | -"])
    expect(found(`name | pic\n${line}\n${row}`), line).toEqual(
      line.startsWith("*") ? [] : ["![a](u)"],
    );
  // Below text without a pipe it is a list item, so the backticks are one code span.
  expect(found(`name\n- | -\n${row}`)).toEqual([]);
  expect(found(`> name | pic\n> - | -\n> ${row}`)).toEqual(["![a](u)"]);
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
  const table = "![a](b)\n\na|b\n-|-\n";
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
    '<a b="',
    "<a b='",
    "<a:",
    "<a\n",
    "<?",
    "<!A",
    ` q="<a q='" q='`,
    "a\r",
    "a\r\n",
  ]) {
    const text = `![a](b)\n${part.repeat(Math.ceil(250_000 / part.length))}`;
    const started = performance.now();
    runNow(scanMarkdown(text));
    expect(performance.now() - started, part).toBeLessThan(3_000);
  }
  // Rows without a mark, and one long tag that never ends. Larger, so that work that grows
  // with the square of the length is far above the limit.
  for (const text of [
    table + "x\n".repeat(1_000_000),
    table.replace(/\n/g, "\r\n") + "123.45\r\n".repeat(250_000),
    `![a](b)\n\nx <a ${"b ".repeat(1_000_000)}`,
    `![a](b)\n\nx <a ${"b='<a ' ".repeat(250_000)}`,
  ]) {
    const started = performance.now();
    runNow(scanMarkdown(text));
    expect(performance.now() - started, text.slice(0, 40)).toBeLessThan(5_000);
  }
});

it("finds images next to text that only looks like a tag", () => {
  for (const text of [
    "Open <Settings and look at ![a](b)\nthen press > to go on",
    "if (a <b && ![a](b)) return c => d",
    'x <b c=![a](b) "> y',
    "x </b ![a](b)>",
    "x <!--> ![a](b) -->",
    "x <!---> ![a](b) -->",
    "<!important ![a](b)",
    "<br />\n![a](b)",
  ])
    expect(found(text), text).toEqual(["![a](b)"]);
  expect(found("<Settings ![a](b) -> Shop>\n![c](d)")).toEqual(["![a](b)", "![c](d)"]);
  // A backtick in a tag starts no code span.
  expect(found('<b title="`"> ![a](b) `')).toEqual(["![a](b)"]);
});

it("leaves images in real tags alone", () => {
  for (const text of [
    'x <b title="![a](b)">',
    "x <b c d=e f = '> ![a](b)' />",
    'x <b\n  title="![a](b)"\n/>',
    "<b title='![a](b)'>",
    "x <? ![a](b) ?>",
    "x <https://shop.example/![a](b)>",
  ])
    expect(found(text), text).toEqual([]);
});

it("reads every kind of line end the same way, at unchanged places", () => {
  const lines = [
    "![a](b) `x",
    "y` ![c][one]",
    "",
    "    code ![a](b)",
    "",
    "```md",
    "![a](b)",
    "```",
    "-",
    "  ![in a list](b)",
    "",
    "a | b",
    "- | -",
    "`x | ![a](b)",
    "",
    "<div>",
    "![a](b)",
    "",
    "> ![a two",
    "> lines](b)",
    "",
    "[one]: address",
  ];
  const expected = runNow(scanMarkdown(lines.join("\n")));
  expect(expected.images).toHaveLength(5);
  expect(expected.code).toHaveLength(5);
  expect(runNow(scanMarkdown(lines.join("\r")))).toEqual(expected);

  const text = lines.join("\n");
  // Every line before a place adds one character.
  const moved = (at: number) => at + text.slice(0, at).split("\n").length - 1;
  expect(runNow(scanMarkdown(lines.join("\r\n")))).toEqual({
    images: expected.images.map((image) => ({
      ...image,
      start: moved(image.start),
      end: moved(image.end),
    })),
    code: expected.code.map(([from, to]) => [moved(from), moved(to)]),
  });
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
