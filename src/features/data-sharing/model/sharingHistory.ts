import { z } from "zod";
import { createStoredSetting } from "../../../shared/lib/storedSetting";
import type { SharingDetails, SharingFile } from "./transfers";

const historyKey = "bycoda.data-sharing.history.v1";
const historyLimit = 30;
const receiptMetadata = z.object({
  id: z.string(),
  kind: z.enum(["activity", "diagnostics", "statistics", "tokens"]),
  destination: z.string(),
  sentAt: z.number().min(0).max(8.64e15),
  accountId: z.string().nullable(),
});
type ReceiptMetadata = z.infer<typeof receiptMetadata>;
type Receipt = ReceiptMetadata & { files?: readonly SharingFile[]; linkedToAccount: boolean };

const stored = createStoredSetting<ReceiptMetadata[]>({
  key: historyKey,
  storageEvents: true,
  fallback: [],
  parse: (raw) => z.array(receiptMetadata).safeParse(JSON.parse(raw)).data ?? [],
  serialize: JSON.stringify,
});

export function createSharingHistory(persistent = false) {
  let accountId: string | null = null;
  let snapshot: Receipt[] = [];
  let recent: Receipt[] = [];
  const listeners = new Set<() => void>();

  const refresh = () => {
    const byId = new Map<string, Receipt>();
    for (const row of persistent ? stored.load() : []) {
      byId.set(row.id, { ...row, linkedToAccount: row.accountId !== null });
    }
    for (const row of recent) byId.set(row.id, row);
    snapshot = [...byId.values()]
      .filter((row) => row.accountId === null || row.accountId === accountId)
      .sort((a, b) => b.sentAt - a.sentAt)
      .slice(0, historyLimit);
    for (const listener of listeners) listener();
  };

  return {
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      const unsubscribe = persistent ? stored.subscribe(refresh) : undefined;
      refresh();
      return () => {
        listeners.delete(listener);
        unsubscribe?.();
      };
    },
    setAccount(next: string | null) {
      if (next === accountId) return;
      accountId = next;
      recent = recent.filter((row) => !row.linkedToAccount);
      refresh();
    },
    async record(details: SharingDetails) {
      const { kind, destination, files, linkedToAccount } = details;
      if (linkedToAccount && accountId === null) return;
      const sentAt = Date.now();
      const owner = linkedToAccount ? accountId : null;
      const entry = { id: crypto.randomUUID(), kind, destination, sentAt, accountId: owner };
      const alreadyRecorded = (row: ReceiptMetadata) =>
        kind === "activity" &&
        row.kind === kind &&
        row.accountId === owner &&
        new Date(row.sentAt).toDateString() === new Date(sentAt).toDateString();
      const save = () => {
        if (linkedToAccount && owner !== accountId) return;
        const previous = persistent ? stored.load() : [];
        if (previous.some(alreadyRecorded) || recent.some(alreadyRecorded)) return;
        recent = [{ ...entry, files, linkedToAccount }, ...recent]
          .slice(0, historyLimit)
          .map((row, index) => (index < 5 ? row : { ...row, files: undefined }));
        if (persistent) stored.save([entry, ...previous].slice(0, historyLimit));
        refresh();
      };
      if (persistent && navigator.locks) await navigator.locks.request(historyKey, save);
      else save();
    },
  };
}
