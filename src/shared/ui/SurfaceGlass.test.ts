import { expect, it } from "vitest";
import { surfaceAttributes } from "./Surface";

it("draws a glass floating panel as a veil over a blur, with opaque fallbacks", () => {
  const glass = surfaceAttributes({ variant: "floating", material: "glass" });
  expect(glass["data-surface-material"]).toBe("glass");
  expect(glass["data-surface-role"]).toBe("floating");
  expect(surfaceAttributes({ variant: "floating" })["data-surface-material"]).toBeUndefined();
});
