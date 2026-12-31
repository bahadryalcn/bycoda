import type { AccountState } from "./accountState";
import { EMPTY_SUPPORT_DRAFT, type SupportDraft, type SupportSubmitResult } from "./supportTicket";

export type SupportDraftSnapshot = {
  draft: SupportDraft;
  /** Outcome of the last send, until the draft is edited. */
  result: SupportSubmitResult | null;
  busy: boolean;
};

const EMPTY: SupportDraftSnapshot = { draft: EMPTY_SUPPORT_DRAFT, result: null, busy: false };

/**
 * The unsent support request of the signed-in user, held in memory so it survives leaving
 * Settings and a send finishes without the form on screen. It is never written to disk and is
 * discarded on sign-out or when another user signs in.
 */
export function createSupportDraftStore() {
  let snapshot = EMPTY;
  let owner: string | null = null;
  // Bumped on every discard, so a send that settles afterwards cannot write into the next one.
  let session = 0;
  const listeners = new Set<() => void>();
  const update = (next: SupportDraftSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const reset = () => {
    session++;
    owner = null;
    update(EMPTY);
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset,
    follow(state: AccountState) {
      // "starting" and "signing-in" do not say who the user is yet.
      if (state.phase !== "signed-in" && state.phase !== "signed-out") return;
      const next = state.phase === "signed-in" ? state.context.user.id : null;
      if (next === owner) return;
      if (owner !== null) reset();
      owner = next;
    },
    edit(draft: SupportDraft) {
      // A rejection of the fields stays: its errors follow the draft as it changes.
      const result = snapshot.result?.status === "invalid" ? snapshot.result : null;
      update({ ...snapshot, draft, result });
    },
    async send(submit: (draft: SupportDraft) => Promise<SupportSubmitResult>) {
      if (snapshot.busy) return;
      const startedIn = session;
      const sent = snapshot.draft;
      update({ ...snapshot, busy: true });
      try {
        const result = await submit(sent);
        if (session !== startedIn) return;
        const { draft } = snapshot;
        const unchanged =
          draft.subject === sent.subject &&
          draft.body === sent.body &&
          draft.category === sent.category;
        update({
          ...snapshot,
          result,
          draft: result.status === "sent" && unchanged ? EMPTY_SUPPORT_DRAFT : draft,
        });
      } finally {
        if (session === startedIn) update({ ...snapshot, busy: false });
      }
    },
  };
}

export const supportDraft = createSupportDraftStore();
