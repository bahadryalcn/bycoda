import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Regression for #330: plan step and code line numbers use the shared caption scale.
const here = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(resolve(here, file), "utf8");
const stylesheets = ["index.css", "bycoda.css", "../features/sessions/ui/PlanStepsBurst.css"].map(
  read,
);
const css = stylesheets.join("\n");

function declarations(selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g"))].map(
    (match) => match[1]!,
  );
}

describe("chat markdown type scale floor", () => {
  it("renders plan step numbers with shared caption Text", () => {
    expect(read("../features/sessions/ui/PlanStepsBurst.tsx")).toMatch(
      /<Text\b(?=[^>]*\bclassName="plan-step-number")(?=[^>]*\bsize="caption")[^>]*>/,
    );
  });

  it("sets code line numbers from the caption token", () => {
    const blocks = declarations(
      '.agent-markdown [data-streamdown="code-block-body"] code > span::before',
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("font-size: var(--ui-font-caption);");
  });

  it("defines one product control radius and maps the Arc radius to it", () => {
    const index = stylesheets[0]!;
    expect(index.match(/--ui-radius-control:[^;]*;/g)).toEqual(["--ui-radius-control: 0.5rem;"]);
    expect(index).toContain("--radius-control: var(--ui-radius-control);");
    expect(index).not.toMatch(
      /(?<![\w-])(?:--ui-control-radius|--control-radius|--ui-font-micro|--ui-leading-micro|--text-ui-micro):/,
    );
  });

  it("keeps literal font sizes at or above the smallest legacy size", () => {
    const floorPx = 11;
    for (const sheet of stylesheets) {
      for (const match of sheet.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
        expect(Number(match[1]), match[0]).toBeGreaterThanOrEqual(floorPx);
      }
    }
  });
});
