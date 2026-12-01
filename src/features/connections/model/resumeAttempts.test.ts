import { expect, it } from "vitest";
import { beginResume, isResuming } from "./resumeAttempts";

it("allows one resume per chat at a time", () => {
  const end = beginResume("chat")!;
  expect(isResuming("chat")).toBe(true);
  expect(beginResume("chat")).toBeUndefined();
  expect(isResuming("other")).toBe(false);
  end();
  expect(isResuming("chat")).toBe(false);
  beginResume("chat")!();
});
