import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LOTR_IDS } from "./lotr/lotrCrew";
import { MATRIX_IDS } from "./matrix/matrixCrew";
import { STAR_WARS_ARTWORK } from "./starWarsCrew";

const UI_DIR = dirname(fileURLToPath(import.meta.url));

const RIG_LOADERS = [
  {
    name: "star-wars",
    modulePath: resolve(UI_DIR, "starWarsRig.ts"),
    ids: STAR_WARS_ARTWORK.map(({ id }) => id),
  },
  {
    name: "lotr",
    modulePath: resolve(UI_DIR, "lotr/lotrRig.ts"),
    ids: LOTR_IDS,
  },
  {
    name: "matrix",
    modulePath: resolve(UI_DIR, "matrix/matrixRig.ts"),
    ids: MATRIX_IDS,
  },
] as const;

describe("rigged crew SVG asset resolution", () => {
  it.each(RIG_LOADERS)(
    "uses file-relative import.meta.glob paths for $name so Vite's apps/desktop root bundles every character SVG",
    ({ modulePath, ids }) => {
      const source = readFileSync(modulePath, "utf8");
      const globMatch = source.match(/import\.meta\.glob<string>\("([^"]+)"/);
      expect(globMatch).not.toBeNull();
      const pattern = globMatch![1];
      // Leading-slash globs resolve against Vite's `root` (`apps/desktop`), where `public/` does not live.
      expect(pattern.startsWith(".")).toBe(true);
      expect(pattern.endsWith("/*.svg")).toBe(true);

      const folder = resolve(dirname(modulePath), pattern.slice(0, -"/*.svg".length));
      for (const id of ids) {
        const svg = readFileSync(resolve(folder, `${id}.svg`), "utf8");
        expect(svg).toContain("<svg");
        expect(svg).toContain("data-part=");
      }
    },
  );
});
