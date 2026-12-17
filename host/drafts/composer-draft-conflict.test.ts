import { expect, it } from "vitest";
import { HostStore } from "../store";
import { ComposerDrafts } from "./composer-drafts";

it("refuses a stale text patch after another writer replaces only the end of an attachment", async () => {
  const store = new HostStore(":memory:");
  try {
    await store.ready;
    const drafts = new ComposerDrafts(store, () => 100);
    const original = {
      text: "same",
      attachments: [{ id: "file", data: "A".repeat(40_000) + "B" }],
      mcpTags: [],
    };
    const { compactTextToken } = await drafts.set("one", original);
    expect(compactTextToken).toBeTruthy();
    // A legacy writer can update just the tail without changing time, size,
    // attachment ids or the prefix used for the compact text replacement.
    await store.db
      .prepare(
        "UPDATE composer_drafts SET draft_json=replace(draft_json, 'AAAAAB', 'AAAAAC') WHERE session_id=?",
      )
      .run("one");
    expect((await drafts.patchText("one", "stale", compactTextToken!)).applied).toBe(false);
    const listed = await drafts.list();
    expect(listed.drafts[0].draft.text).toBe("same");
    const fresh = listed.compactTextTokens?.one;
    expect(fresh).toBeTruthy();
    expect((await drafts.patchText("one", "updated", fresh!)).applied).toBe(true);
    expect((await drafts.list()).drafts[0].draft).toEqual({
      ...original,
      text: "updated",
      attachments: [{ id: "file", data: "A".repeat(40_000) + "C" }],
    });
  } finally {
    await store.close();
  }
});
