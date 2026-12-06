import { afterEach, expect, it } from "vitest";
import { clearComposerDraft, setComposerDraft } from "../../sessions/model/draftCache";
import { newSession } from "../../sessions/model/session";
import { isReplaceableBlankSession } from "./sessionPreview";

const session = { ...newSession("claude", "/repo"), id: "typed-new-chat" };
afterEach(() => clearComposerDraft(session.id));

it("never lets another conversation replace a new chat holding an unsent prompt", () => {
  expect(isReplaceableBlankSession(session)).toBe(true);
  setComposerDraft(session.id, "A long prompt I have not sent yet");
  expect(isReplaceableBlankSession(session)).toBe(false);
  expect(isReplaceableBlankSession(undefined)).toBe(false);
});
