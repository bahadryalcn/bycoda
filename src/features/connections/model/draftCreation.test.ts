// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import { draftCreateRequestKey, draftCreationKey, forgetDraftCreation } from "./draftCreation";

beforeEach(() => localStorage.clear());

it("forgets the reserved identity of a deleted conversation so the tab can create again", () => {
  const key = draftCreationKey("env", { id: "tab", cwd: "/work" });
  localStorage.setItem(key, "reserved");
  localStorage.setItem(draftCreateRequestKey(key), "request");
  localStorage.setItem(`${key}:snapshot`, "{}");
  forgetDraftCreation(key);
  expect(localStorage.length).toBe(0);
});

it("forgets the identity when the Host assigned the deleted conversation its own id", () => {
  // A Host without managed creation ignores the reserved id, which was still the command id.
  const key = draftCreationKey("env", { id: "tab", cwd: "/work" });
  const other = draftCreationKey("env", { id: "other-tab", cwd: "/work" });
  localStorage.setItem(key, "reserved");
  localStorage.setItem(draftCreateRequestKey(key), "request");
  localStorage.setItem(other, "kept");
  forgetDraftCreation(key);
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem(draftCreateRequestKey(key))).toBeNull();
  expect(localStorage.getItem(other)).toBe("kept");
});
