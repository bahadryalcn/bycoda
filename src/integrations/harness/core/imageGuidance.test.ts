import { expect, it } from "vitest";
import { imageGuidance } from "./imageGuidance";
import { IMAGE_MODELS_KEY } from "../../../shared/model/host-contracts/image-models";

it("keeps automatic sessions to one discovery line", () => {
  const hint = imageGuidance(undefined);
  expect(hint).toContain("conversation_images_status");
  expect(hint.split("\n")).toHaveLength(1);
});

it("uses the same discovery pointer for fixed and automatic selection", () => {
  const hint = imageGuidance({ [IMAGE_MODELS_KEY]: '["antigravity","codex"]' });
  expect(hint).toBe(imageGuidance(undefined));
  expect(imageGuidance({ [IMAGE_MODELS_KEY]: "[]" })).toBe("");
});
