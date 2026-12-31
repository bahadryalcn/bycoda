import { describe, expect, it } from "vitest";
import type { AccountState } from "./accountState";
import { createSupportDraftStore } from "./supportDraft";
import type { SupportDraft, SupportSubmitResult } from "./supportTicket";
import { ACCOUNT_CONTEXT } from "./testFixtures";

const signedIn = (id: string): AccountState => ({
  phase: "signed-in",
  context: { ...ACCOUNT_CONTEXT, user: { ...ACCOUNT_CONTEXT.user, id } },
  deviceId: "dev_1",
  verifiedAt: 1,
  stale: false,
});
const signedOut: AccountState = { phase: "signed-out", notice: null, message: null };
const draft: SupportDraft = { category: "bug", subject: "Sync", body: "Stuck" };

describe("support draft store", () => {
  it.each([
    ["sign-out", signedOut],
    ["another user", signedIn("usr_2")],
  ])("drops the draft and a send in flight on %s", async (_name, next) => {
    const store = createSupportDraftStore();
    store.follow(signedIn("usr_1"));
    store.edit(draft);
    let complete!: (result: SupportSubmitResult) => void;
    const sending = store.send(() => new Promise((resolve) => (complete = resolve)));
    store.follow(next);
    expect(store.getSnapshot().draft.body).toBe("");
    complete({ status: "failed" });
    await sending;
    expect(store.getSnapshot()).toMatchObject({ result: null, busy: false, draft: { body: "" } });
  });

  it("keeps the draft while the same user is re-checked, and never sends twice", async () => {
    const store = createSupportDraftStore();
    store.follow(signedIn("usr_1"));
    store.edit(draft);
    store.follow({ phase: "starting" });
    store.follow(signedIn("usr_1"));
    expect(store.getSnapshot().draft).toEqual(draft);
    let calls = 0;
    const submit = async (): Promise<SupportSubmitResult> => {
      calls++;
      return { status: "failed" };
    };
    await Promise.all([store.send(submit), store.send(submit)]);
    expect(calls).toBe(1);
    expect(store.getSnapshot()).toMatchObject({ result: { status: "failed" }, draft });
  });
});
