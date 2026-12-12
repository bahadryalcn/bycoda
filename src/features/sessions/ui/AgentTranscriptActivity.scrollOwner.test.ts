import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// One scroll owner for an expanded turn work fold: the fold scrolls, and a phase
// opened inside it must not become a second bounded scroller.
const css = readFileSync(resolve(process.cwd(), "src/styles/index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

function ruleBody(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

describe("expanded turn work fold scroll ownership", () => {
  it("unbounds a phase that sits inside the bounded fold", () => {
    const body = ruleBody('.zen-fold-window .zen-phase-body[data-open="true"] > .zen-phase-live');
    expect(body).toMatch(/max-height:\s*none/);
    expect(body).toMatch(/overflow:\s*visible/);
  });

  it("keeps the fold as the bounded scroller", () => {
    const body = ruleBody(".zen-fold-window");
    expect(body).toMatch(/max-height:\s*min\(26rem,\s*55vh\)/);
    expect(body).toMatch(/overflow:\s*auto/);
  });

  it("keeps the standalone phase window bounded outside a fold", () => {
    expect(css.match(/\.zen-phase-body > \.zen-phase-live \{\s*max-height:/g)).toHaveLength(1);
  });
});
