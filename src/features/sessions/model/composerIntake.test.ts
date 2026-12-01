import { expect, it, vi } from "vitest";
import { offerComposerIntake, returnToComposer } from "./composerIntake";

it("returns a text only to the open composer, and only when it takes it", () => {
  expect(returnToComposer("chat", "Check the shop")).toBe(false);
  const first = vi.fn(() => true);
  const second = vi.fn(() => false);
  const closeFirst = offerComposerIntake("chat", first);
  expect(returnToComposer("chat", "Check the shop")).toBe(true);
  expect(first).toHaveBeenCalledWith("Check the shop");
  const closeSecond = offerComposerIntake("chat", second);
  // The old composer closes after the new one opened.
  closeFirst();
  expect(returnToComposer("chat", "Check the shop")).toBe(false);
  expect(second).toHaveBeenCalledOnce();
  closeSecond();
  expect(returnToComposer("chat", "Check the shop")).toBe(false);
  expect(second).toHaveBeenCalledOnce();
});
