// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import { draftCreateRequestKey, draftCreationKey, forgetDraftCreation } from "./draftCreation";

beforeEach(() => localStorage.clear());

it("forgets the reserved identity of a deleted conversation so the tab can create again", () => {
  const key = draftCreationKey("env", { id: "tab", cwd: "/work" });
  localStorage.setItem(key, "reserved");
  localStorage.setItem(draftCreateRequestKey(key), "request");
  localStorage.setItem(`${key}:snapshot`, "{}");
  forgetDraftCreation(key, "reserved");
  expect(localStorage.length).toBe(0);
});

it("keeps the identity when another conversation was deleted", () => {
  const key = draftCreationKey("env", { id: "tab", cwd: "/work" });
  localStorage.setItem(key, "reserved");
  forgetDraftCreation(key, "other");
  expect(localStorage.getItem(key)).toBe("reserved");
});
