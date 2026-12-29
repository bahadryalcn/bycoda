import type { SocialCollection, SocialSnapshot } from "./social";

const collectionFields: Partial<Record<SocialCollection, keyof SocialSnapshot>> = {
  campaigns: "campaigns",
  publishingPlans: "publishingPlans",
  threads: "threads",
  contacts: "contacts",
  rules: "rules",
  jobs: "jobs",
  drafts: "drafts",
};

/** Preserve the concrete row type selected by this collection key. */
function mergeRelatedRows<Key extends string, Row extends { id: string }>(
  field: Key,
  target: Partial<Record<NoInfer<Key>, Row[]>>,
  oldRows: Row[],
  newRows: Row[],
): void {
  if (oldRows.length || newRows.length)
    target[field] = [...new Map([...oldRows, ...newRows].map((row) => [row.id, row])).values()];
}

/** Merge one bounded offset page into rows already loaded for same query scope. */
export function appendSocialWorkspacePage(
  previous: SocialSnapshot | undefined,
  next: SocialSnapshot,
  offsets: Partial<Record<SocialCollection, number>> = {},
): SocialSnapshot {
  if (!previous) return next;
  const merged = { ...previous, ...next };
  // The Host states only the campaigns of the page it returns, so earlier pages keep theirs.
  if (previous.campaignStates || next.campaignStates)
    merged.campaignStates = { ...previous.campaignStates, ...next.campaignStates };
  if (previous.campaignLocks || next.campaignLocks)
    merged.campaignLocks = { ...previous.campaignLocks, ...next.campaignLocks };
  if (previous.related || next.related) {
    const related = { ...previous.related, ...next.related };
    mergeRelatedRows(
      "campaigns",
      related,
      previous.related?.campaigns ?? [],
      next.related?.campaigns ?? [],
    );
    mergeRelatedRows(
      "contacts",
      related,
      previous.related?.contacts ?? [],
      next.related?.contacts ?? [],
    );
    mergeRelatedRows("jobs", related, previous.related?.jobs ?? [], next.related?.jobs ?? []);
    if (previous.related?.currentReplyDraftIds || next.related?.currentReplyDraftIds)
      related.currentReplyDraftIds = [
        ...new Set([
          ...(previous.related?.currentReplyDraftIds ?? []),
          ...(next.related?.currentReplyDraftIds ?? []),
        ]),
      ];
    mergeRelatedRows(
      "replyReplacements",
      related,
      previous.related?.replyReplacements ?? [],
      next.related?.replyReplacements ?? [],
    );
    mergeRelatedRows(
      "threads",
      related,
      previous.related?.threads ?? [],
      next.related?.threads ?? [],
    );
    merged.related = related;
  }
  for (const [collection, field] of Object.entries(collectionFields) as [
    SocialCollection,
    keyof SocialSnapshot,
  ][]) {
    const offset = offsets[collection] ?? 0;
    const page = next.pages?.[collection];
    if (!field || offset <= 0 || !page || (field === "publishingPlans" && !next.publishingPlans))
      continue;
    const oldRows = previous[field];
    const newRows = next[field];
    if (!Array.isArray(oldRows) || !Array.isArray(newRows)) continue;
    const byId = new Map<string, (typeof newRows)[number]>();
    for (const row of [...oldRows, ...newRows] as { id: string }[])
      byId.set(row.id, row as (typeof newRows)[number]);
    (merged as Record<string, unknown>)[field] = [...byId.values()];
  }
  return merged;
}

export function socialRows<T extends { id: string }>(rows: T[], related: T[] = []): T[] {
  return [...new Map([...related, ...rows].map((row) => [row.id, row])).values()];
}
