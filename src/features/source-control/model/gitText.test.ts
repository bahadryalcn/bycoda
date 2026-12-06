import { describe, expect, it } from "vitest";
import { sanitizeCommitSubject } from "./gitText";

describe("sanitizeCommitSubject", () => {
  it("cuts at 72 units without leaving half of an astral character", () => {
    const subject = `${"a".repeat(71)}🎉 trailing words`;
    const cut = sanitizeCommitSubject(subject);
    expect(cut).toBe("a".repeat(71));
    expect(cut.isWellFormed()).toBe(true);
  });
});
