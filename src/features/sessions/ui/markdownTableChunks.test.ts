// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";
import { markdownTableChunks } from "./markdownTableChunks";

const table = (rows: number) =>
  `| Name | Value |\n| :-- | --: |\n${Array.from({ length: rows }, (_, i) => `| row ${i} | **${i}** |`).join("\n")}`;

describe("markdownTableChunks", () => {
  it("keeps every settled group unchanged while rows arrive", () => {
    const before = markdownTableChunks(table(120))!;
    const after = markdownTableChunks(`${table(120)}\n| row 120 | **12`)!;
    expect(before.bodies).toHaveLength(3);
    expect(after.head).toBe(before.head);
    expect(after.bodies.slice(0, 2)).toEqual(before.bodies.slice(0, 2));
    expect(after.bodies[2]).toBe(`${before.bodies[2]}\n| row 120 | **12`);
  });

  it.each([
    ["a header without rows", "| A | B |\n| --- | --- |\n"],
    ["a header that does not match its delimiter", "| A | B |\n| --- |\n| 1 |"],
    ["pipe lines without a delimiter", "| A |\n| B |\n| C |"],
    ["a line the parser may end the table at", "| A |\n| --- |\n| 1 |\n- item"],
  ])("leaves %s to the parser", (_, content) => {
    expect(markdownTableChunks(content)).toBeUndefined();
  });

  it("counts an escaped pipe as cell text", () => {
    expect(markdownTableChunks("| A \\| B | C |\n| --- | --- |\n| 1 | 2 |")).toBeDefined();
  });
});

it("renders a grouped table as one table with every row, its alignment and formatting", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(AgentMarkdown, { text: table(120) }));
  expect(host.querySelectorAll("table")).toHaveLength(1);
  expect(host.querySelectorAll("thead tr")).toHaveLength(1);
  const rows = [...host.querySelectorAll("tbody tr")];
  expect(rows.map((row) => row.textContent)).toEqual(
    Array.from({ length: 120 }, (_, i) => `row ${i}${i}`),
  );
  expect(rows[119].querySelector('[data-streamdown="strong"]')?.textContent).toBe("119");
  expect(rows[119].querySelectorAll("td")[1].style.textAlign).toBe("right");
});
