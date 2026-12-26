import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MetaLine } from "./MetaLine";

it("keeps zero and distinct accessible facts without empty list entries", () => {
  const render = (items: ReactNode[]) => renderToStaticMarkup(createElement(MetaLine, { items }));
  expect(render([null, false, "", " "])).toBe("");
  const html = render(["SSH", false, null, " ", 0]);
  expect(html.match(/role="listitem"/g)).toHaveLength(2);
  expect(html).toContain(">SSH<");
  expect(html).toContain(">0<");
});
