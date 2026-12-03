import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Source guards for two costs measured in the installed app (240 Hz display, interface size
 * 110%, 2026-12-04):
 *
 * - An animation the compositor cannot run stays on the main thread and restyles on every
 *   display refresh, whatever its `steps()` say: 240 style passes a second for one small element.
 *   The compositor runs `transform` and `opacity` of HTML boxes only; an SVG element's transform
 *   leaves it at any interface size other than 100%.
 * - A `:has()` whose anchor is the document root and whose argument can match any descendant
 *   restyles the whole document each time it is rechecked: 50 to 130 ms per pass with 10,000
 *   elements. A direct-child argument (`:has(> x)`) on a smaller box measured as free.
 */
const bare = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const sheets = (readdirSync("src", { recursive: true }) as string[])
  .map((file) => `src/${file.replaceAll("\\", "/")}`)
  .filter((file) => file.endsWith(".css"))
  .map((file) => ({ file, css: bare(readFileSync(file, "utf8")) }));

/** The properties each `@keyframes` block animates, by name. */
function keyframes(css: string) {
  const found = new Map<string, Set<string>>();
  for (const match of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    let depth = 1;
    let index = match.index + match[0].length;
    const start = index;
    while (depth > 0 && index < css.length) {
      if (css[index] === "{") depth++;
      else if (css[index] === "}") depth--;
      index++;
    }
    const properties = new Set<string>();
    for (const declaration of css.slice(start, index).matchAll(/(?:^|[{;])\s*([a-z-]+)\s*:/g)) {
      properties.add(declaration[1]!);
    }
    found.set(match[1]!, properties);
  }
  return found;
}

const globalKeyframes = new Map<string, Set<string>>();
for (const { css } of sheets)
  for (const [name, properties] of keyframes(css)) globalKeyframes.set(name, properties);

describe("rendering cost", () => {
  it("runs every endless animation on the compositor", () => {
    const offenders: string[] = [];
    for (const { file, css } of sheets) {
      const local = keyframes(css);
      for (const match of css.matchAll(/animation\s*:\s*([^;}]*\binfinite\b[^;}]*)/g)) {
        const name = match[1]!
          .split(/[\s,]+/)
          .find((word) => local.has(word) || globalKeyframes.has(word));
        if (!name) continue;
        const animated = [...(local.get(name) ?? globalKeyframes.get(name))!];
        const slow = animated.filter(
          (property) => property !== "transform" && property !== "opacity",
        );
        if (slow.length) offenders.push(`${file}: ${name} animates ${slow.join(", ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("pulses the HTML box around the context bolt, never the SVG", () => {
    const css = sheets.find(({ file }) =>
      file.endsWith("features/sessions/ui/chat-controls.css"),
    )!.css;
    expect(css).toMatch(/\.context-speed-pulse\s*\{[^}]*animation:\s*context-speed-charge/);
    expect(css).not.toMatch(/\.context-speed-bolt\s*\{[^}]*animation\s*:/);
  });

  it("anchors no :has() on the document root", () => {
    const offenders: string[] = [];
    for (const { file, css } of sheets) {
      for (const match of css.matchAll(
        /(?:^|[\s,>+~(])((?:html|:root|body)(?![\w-])[^\s,>+~{]*:has\()/gm,
      )) {
        offenders.push(`${file}: ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
