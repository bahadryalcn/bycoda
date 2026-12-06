import { describe, expect, it } from "vitest";
import { codexStructuredResultText } from "./codexStructuredResult";

describe("codexStructuredResultText", () => {
  it("never ends in half a surrogate pair when the result is shortened", () => {
    for (let pad = 7900; pad < 7960; pad++) {
      const text = codexStructuredResultText({ text: "x".repeat(pad) + "🚀" + "y".repeat(300) });
      expect(text?.isWellFormed()).toBe(true);
      expect(text?.endsWith("[structured result shortened]")).toBe(true);
    }
  });
});
