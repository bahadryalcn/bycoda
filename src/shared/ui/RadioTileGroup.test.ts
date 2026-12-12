import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("centers portrait radio tiles so grid columns do not left-align icon+label content", () => {
  const css = readFileSync(new URL("./RadioTileGroup.module.css", import.meta.url), "utf8");
  expect(css).toMatch(
    /\.tiles\[data-tile-layout="portrait"\]\s+\.tile\s*\{[^}]*justify-content:\s*center;[^}]*text-align:\s*center;/s,
  );
});
