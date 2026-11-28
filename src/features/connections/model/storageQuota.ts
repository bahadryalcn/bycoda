import { evictRemoteSummaryCache } from "./remoteSummaryCache";

export const isQuotaError = (error: unknown): boolean =>
  !!error &&
  typeof error === "object" &&
  ((error as { name?: string }).name === "QuotaExceededError" ||
    (error as { name?: string }).name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    (error as { code?: number }).code === 22);

/**
 * Writes state that must persist. A full store is cleaned in steps, cheapest loss first: the
 * caller's own records nothing needs (`sweep`), then the disposable remote list cache. Each step
 * is followed by one retry; with nothing left to free, the quota error is thrown unchanged, so a
 * caller that persists first never acts on a write that did not happen.
 */
export function setItemFreeingSpace(
  storage: Pick<Storage, "setItem">,
  key: string,
  value: string,
  sweep?: () => unknown,
): void {
  const steps = [sweep, evictRemoteSummaryCache].filter((step) => step !== undefined);
  for (let attempt = 0; ; attempt++) {
    try {
      storage.setItem(key, value);
      return;
    } catch (error) {
      if (!isQuotaError(error) || attempt >= steps.length) throw error;
    }
    steps[attempt]();
  }
}
