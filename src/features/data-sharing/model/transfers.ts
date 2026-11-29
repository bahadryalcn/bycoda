import { createStoredSetting } from "../../../shared/lib/storedSetting";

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
};
type Transfer = SharingDetails & {
  id: number;
  allowToday?: () => boolean;
  /** Persists the category mode from the review, e.g. Always send or Never send. */
  save(mode: SharingMode): boolean;
  inspect(open: boolean): void;
  decide(send: boolean, source?: "user"): void;
};
/** `expired` hides the notice but keeps its details open-able until dismissed or replaced. */
type Receipt = SharingDetails & { id: number; sentAt: number; expired?: boolean };
/** A receipt notice leaves this long after the send, even while the window is unfocused. */
export const RECEIPT_NOTICE_MS = 15_000;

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

const activityReceiptDay = createStoredSetting<string>({
  key: "bycoda.data-sharing.activity.receipt-day",
  fallback: "",
  parse: (value) => value,
  serialize: (value) => value,
});
export const sharingNotices = createStoredSetting({
  key: "bycoda.data-sharing.notices",
  event: "bycoda:data-sharing:notices",
  storageEvents: true,
  fallback: true,
  parse: (value) => value !== "off",
  serialize: (value) => (value ? "on" : "off"),
});

// Only the head of the queue is visible. Send every time skips the queue and leaves a receipt.
export function createTransferQueue(receiptsEnabled: () => boolean) {
  let pending: Transfer[] = [];
  let receipts: Receipt[] = [];
  let accountGeneration = 0;
  let sequence = 0;
  let lastActivityReceiptDay = "";
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    pending: () => pending[0] ?? null,
    receipts: () => receipts,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dismiss(id: number) {
      receipts = receipts.filter((receipt) => receipt.id !== id);
      notify();
    },
    clearReceipts() {
      if (!receipts.length) return;
      receipts = [];
      notify();
    },
    accountChanged() {
      accountGeneration++;
      for (const item of pending.filter((item) => item.linkedToAccount)) item.decide(false);
      receipts = receipts.filter((receipt) => !receipt.linkedToAccount);
      notify();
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
      // A choice made in the open details already answered the notice; no receipt repeats it.
      let answeredInDetails = false;
      const review = () =>
        new Promise<boolean>((resolve) => {
          let unsubscribe: (() => void) | undefined;
          let inspecting = false;
          const cancel = () => transfer.decide(false);
          const transfer: Transfer = {
            ...details,
            id,
            allowToday:
              isActivity && activityAccountId
                ? () => activityPreference.save(activityGrant(activityAccountId))
                : undefined,
            save: (next) => permission.save(next),
            inspect(open) {
              inspecting = open;
            },
            decide(yes, source) {
              if (!pending.includes(transfer)) return;
              answeredInDetails = inspecting;
              unsubscribe?.();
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
          if (isActivity) {
            unsubscribe = activitySharing.subscribe(() => {
              const current = permission.load();
              if (current === "off" || reviewDeferred(current)) transfer.decide(false);
              else if (maySyncActivity(current)) transfer.decide(true);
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
      if (receiptsEnabled() && sameAccount() && !signal?.aborted) {
        const sentAt = new Date();
        if (isActivity) {
          const day = sentAt.toDateString();
          if (lastActivityReceiptDay === day || activityReceiptDay.load() === day) return true;
          lastActivityReceiptDay = day;
          activityReceiptDay.save(day);
          receipts = receipts.filter((receipt) => receipt.kind !== "activity");
        }
        if (!answeredInDetails) {
          receipts = [...receipts.slice(-4), { ...details, id, sentAt: sentAt.getTime() }];
          // A background send should not wait for the owner to return: the notice expires on the
          // wall clock instead of the toast's focused-time budget.
          setTimeout(() => {
            if (!receipts.some((receipt) => receipt.id === id && !receipt.expired)) return;
            receipts = receipts.map((receipt) =>
              receipt.id === id ? { ...receipt, expired: true } : receipt,
            );
            notify();
          }, RECEIPT_NOTICE_MS);
        }
        notify();
      }
      return true;
    },
  };
}

export const dataTransfers = createTransferQueue(sharingNotices.load);

export const jsonSharingFile = (name: string, body: unknown): SharingFile => ({
  name,
  text: JSON.stringify(body, null, 2),
});
