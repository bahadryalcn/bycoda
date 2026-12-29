import { t } from "../../../../shared/i18n";
import type { AiAction } from "../../model/autonomy";
import type { SocialDraft, SocialJob, SocialThread } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";

/** A job the Host holds until the owner approves the draft or campaign it came from. */
export function heldForApproval(job: SocialJob): boolean {
  return job.status === "review" && job.reviewReason === "awaiting_approval";
}

/** Kind-aware Cancel label so a held reply or message is never called a post. */
export function cancelJobLabel(kind: SocialJob["kind"]): string {
  switch (kind) {
    case "publish":
      return t("Cancel post");
    case "reply":
      return t("Cancel reply");
    case "message":
      return t("Cancel message");
    case "comment":
      return t("Cancel comment");
  }
}

export function campaignFor(job: SocialJob) {
  return job.followUp?.source.kind === "first-comment"
    ? job.followUp.source.campaignId
    : job.campaignId;
}

export async function threadForDraft(client: SocialClient, draft: SocialDraft) {
  if (!draft.threadId) return undefined;
  const thread = await client.request<SocialThread>("thread.read", { id: draft.threadId });
  if (
    thread?.id !== draft.threadId ||
    thread.accountId !== draft.accountId ||
    thread.contactId !== draft.contactId ||
    thread.projectId !== draft.projectId
  )
    throw Error("Conversation changed");
  return thread;
}

export async function resolveJobThread(client: SocialClient, job: SocialJob) {
  if (!job.draftId) return undefined;
  const draft = await client.request<SocialDraft>("drafts.read", { id: job.draftId });
  if (
    draft?.id !== job.draftId ||
    draft.accountId !== job.accountId ||
    draft.kind !== job.kind ||
    (job.contactId && job.contactId !== draft.contactId)
  )
    return undefined;
  return (await threadForDraft(client, draft))?.id;
}

export async function cancelJob(client: SocialClient, job: SocialJob, name: string) {
  const result = await client.request<SocialJob>("jobs.cancel", { id: job.id });
  if (result?.id === job.id && result.accountId === job.accountId) {
    if (result.status === "cancelled") return "";
    if (result.status === "succeeded") return t("Already sent from {p0}.", { p0: name });
  }
  return t("Could not confirm cancellation for {p0}.", { p0: name });
}

/** Jobs read per page; the Host caps a page at 100 and reports the total. */
export const JOB_PAGE = 20;
/** Pages skipped in one read when the Host filtered a whole AI action page away. */
const EMPTY_ACTION_PAGES = 4;

export type JobsRead = { jobs: SocialJob[]; next?: number };
export type ActionsRead = { items: AiAction[]; next?: string };
/** Rows read so far for `request`; a `next` marks a source the Host still holds rows for. */
export type LoadedHistory = {
  request?: object;
  jobs: SocialJob[];
  jobsNext?: number | undefined;
  actions: AiAction[];
  actionsNext?: string | undefined;
};
export type ActivityEntry =
  | { kind: "job"; at: number; job: SocialJob }
  | { kind: "action"; at: number; action: AiAction };

/** One job page. `next` is the offset of the following page, absent when the Host holds no more rows. */
export async function readJobs(
  client: SocialClient,
  projectId: string | undefined,
  offset = 0,
): Promise<JobsRead> {
  const response = await client.sectionSnapshot({
    section: "history",
    limit: JOB_PAGE,
    ...(offset ? { offsets: { jobs: offset } } : {}),
    ...(projectId ? { projectId } : {}),
  });
  const jobs = response.snapshot?.jobs ?? [];
  const page = response.snapshot?.pages?.jobs;
  // The Host clamps an offset past the end, so the effective offset comes from its page.
  const end = (page?.offset ?? offset) + jobs.length;
  return {
    jobs,
    ...(page && jobs.length && end < page.total ? { next: end } : {}),
  };
}

/** One AI action page; the Host scopes it to the accounts the principal can read. */
export async function readActions(client: SocialClient, cursor?: string): Promise<ActionsRead> {
  let page = await client.ai.actions(cursor ? { cursor } : {});
  // The Host filters a page by readable account after slicing it, so it can come back empty with a cursor.
  for (let skipped = 0; skipped < EMPTY_ACTION_PAGES && !page.items.length && page.next; skipped++)
    page = await client.ai.actions({ cursor: page.next });
  return { items: page.items, ...(page.next ? { next: page.next } : {}) };
}

export function appendUnique<T extends { id: string }>(rows: T[], more: T[]): T[] {
  return [...new Map([...rows, ...more].map((row) => [row.id, row])).values()];
}

const oldest = (times: number[]) => (times.length ? Math.min(...times) : undefined);

/**
 * Jobs and AI actions as one newest-first list. A source with more rows on the Host may still hold
 * rows newer than what the other source has loaded further back, so entries older than the oldest
 * row of every unfinished source wait until that source loads past them.
 */
export function mergeActivity(
  jobs: SocialJob[],
  actions: AiAction[],
  jobsMore: boolean,
  actionsMore: boolean,
): { entries: ActivityEntry[]; held: number } {
  const all: ActivityEntry[] = [
    ...jobs.map((job): ActivityEntry => ({
      kind: "job",
      at: job.createdAt,
      job,
    })),
    ...actions.map((action): ActivityEntry => ({
      kind: "action",
      at: action.at,
      action,
    })),
  ].sort((a, b) => b.at - a.at);
  const edges = [
    ...(jobsMore ? [oldest(jobs.map((job) => job.createdAt))] : []),
    ...(actionsMore ? [oldest(actions.map((action) => action.at))] : []),
  ].filter((edge): edge is number => edge !== undefined);
  const frontier = edges.length ? Math.max(...edges) : -Infinity;
  const entries = all.filter((entry) => entry.at >= frontier);
  return { entries, held: all.length - entries.length };
}
