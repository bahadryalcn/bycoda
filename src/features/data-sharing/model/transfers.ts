import { createStoredSetting } from "../../../shared/lib/storedSetting";
import { createSharingHistory } from "./sharingHistory";

export type SharingMode = "off" | "ask" | "auto";
export type SharingKind = "diagnostics" | "activity" | "statistics" | "tokens";
export type SharingFile = { name: string; text: string };
export type SharingDetails = {
  kind: SharingKind;
  destination: string;
  files: readonly SharingFile[];
  linkedToAccount: boolean;
};
/** A category's stored mode. `save` returns whether the choice was persisted. */
export type SharingPermission = {
  load(): SharingMode;
  save(mode: SharingMode): boolean;
  subscribe?(listener: () => void): () => void;
  /** Records an explicit decision to skip this review. */
  onDeclined?(): void;
};
type Transfer = SharingDetails & {
  id: number;
  allowToday?: () => boolean;
  /** Persists the category mode from the review, e.g. Always send or Never send. */
  save(mode: SharingMode): boolean;
  decide(send: boolean, source?: "user"): void;
};

export function sharingMode(kind: SharingKind, fallback: SharingMode) {
  return createStoredSetting<SharingMode>({
    key: `bycoda.data-sharing.${kind}`,
    event: `bycoda:data-sharing:${kind}`,
    storageEvents: true,
    fallback,
    parse: (value) => (value === "auto" || value === "ask" || value === "off" ? value : fallback),
    serialize: (value) => value,
  });
}

const activityPreference = createStoredSetting<string>({
  key: "bycoda.data-sharing.activity",
  event: "bycoda:data-sharing:activity",
  storageEvents: true,
  fallback: "ask",
  parse: (value) => value,
  serialize: (value) => value,
});

const activityGrant = (accountId: string) => JSON.stringify([new Date().toDateString(), accountId]);
const activityReviewDeferred = (accountId: string) => `deferred:${activityGrant(accountId)}`;

export const activitySharing = {
  load(): SharingMode {
    const value = activityPreference.load();
    return value === "auto" || value === "off" ? value : "ask";
  },
  save: (mode: SharingMode) => activityPreference.save(mode),
  subscribe: activityPreference.subscribe,
};

// Only the head of the review queue is visible. Automatic sends go directly to history.
export function createTransferQueue(history = createSharingHistory()) {
  let pending: Transfer[] = [];
  let accountGeneration = 0;
  let sequence = 0;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    pending: () => pending[0] ?? null,
    history: history.read,
    subscribeHistory: history.subscribe,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    accountChanged(accountId: string | null) {
      accountGeneration++;
      for (const item of pending.filter((item) => item.linkedToAccount)) item.decide(false);
      history.setAccount(accountId);
    },
    async run(
      details: SharingDetails,
      permission: SharingPermission,
      send: () => Promise<unknown>,
      signal?: AbortSignal,
      activityAccountId?: string,
    ): Promise<boolean> {
      const mode = permission.load();
      if (mode === "off" || signal?.aborted) return false;
      const id = ++sequence;
      const generation = accountGeneration;
      const isActivity = details.kind === "activity";
      const reviewDeferred = (current: SharingMode) =>
        isActivity &&
        current === "ask" &&
        !!activityAccountId &&
        activityPreference.load() === activityReviewDeferred(activityAccountId);
      if (reviewDeferred(mode)) return false;
      const maySyncActivity = (current: SharingMode) =>
        isActivity &&
        (current === "auto" ||
          (current === "ask" &&
            !!activityAccountId &&
            activityPreference.load() === activityGrant(activityAccountId)));
      const review = () =>
        new Promise<boolean>((resolve) => {
          let unsubscribe: (() => void) | undefined;
          const cancel = () => transfer.decide(false);
          const transfer: Transfer = {
            ...details,
            id,
            allowToday:
              isActivity && activityAccountId
                ? () => activityPreference.save(activityGrant(activityAccountId))
                : undefined,
            save: (next) => permission.save(next),
            decide(yes, source) {
              if (!pending.includes(transfer)) return;
              unsubscribe?.();
              if (!yes && source === "user") permission.onDeclined?.();
              if (
                source === "user" &&
                isActivity &&
                activityAccountId &&
                permission.load() === "ask"
              ) {
                activityPreference.save(activityReviewDeferred(activityAccountId));
              }
              signal?.removeEventListener("abort", cancel);
              pending = pending.filter((item) => item !== transfer);
              notify();
              resolve(yes);
            },
          };
          pending = [...pending, transfer];
          const subscribe = isActivity ? activitySharing.subscribe : permission.subscribe;
          if (subscribe) {
            unsubscribe = subscribe(() => {
              const current = permission.load();
              if (current === "off" || reviewDeferred(current)) transfer.decide(false);
              else if (current === "auto" || maySyncActivity(current)) transfer.decide(true);
            });
          }
          signal?.addEventListener("abort", cancel, { once: true });
          notify();
        });
      // Send every time is the user's standing answer: only Ask every time shows a review.
      const approved = mode === "auto" || maySyncActivity(mode) || (await review());
      const sameAccount = () => !details.linkedToAccount || generation === accountGeneration;
      if (!approved || signal?.aborted || permission.load() === "off" || !sameAccount())
        return false;
      await send();
      if (sameAccount()) await history.record(details).catch(() => undefined);
      return true;
    },
  };
}

export const dataTransfers = createTransferQueue(createSharingHistory(true));

export const jsonSharingFile = (name: string, body: unknown): SharingFile => ({
  name,
  text: JSON.stringify(body, null, 2),
});
