/** Check often during startup, then slow down if one provider takes a long time. */
export function pendingCatalogRefetchMs(polls: number) {
  if (polls < 10) return 1_000;
  if (polls < 14) return 5_000;
  return 15_000;
}
