import { peekInboxList, type InboxItem } from "./githubTasks";
import { azureDevOpsRepo, azureDevOpsWorkItemDetails } from "./azureDevOps";
import { gitlabRepo, gitlabWorkItemDetails } from "./gitlab";
import { jiraIssueDetails } from "./jira";
import { linearIssueDetails } from "./linear";
import { workItemMatchesMention } from "./workItemMentionLookup";
import { readWithDeadline, searchWorkItemMentions } from "./workItemMentionSearch";
import {
  WorkItemLinkSchema,
  type DesktopWorkItemRef,
  type WorkItemDetails,
  type WorkItemRead,
} from "./workItemRefs";

/** The rows that may give an item's link if its details cannot be read. */
type Known = { rows: () => InboxItem[] };

/**
 * Matching rows of the project's saved Inbox lists. A list belongs to one project and one choice
 * of hidden Jira projects, and an account change in Settings clears it. Rows picked in a
 * composer have no such limits, so they are never used here.
 */
function savedRows(cwd: string, ref: DesktopWorkItemRef): InboxItem[] {
  return [false, true]
    .flatMap(
      (assignedToMe) =>
        peekInboxList([{ path: cwd }], { assignedToMe, state: "open", search: "" })?.items ?? [],
    )
    .filter((item) => workItemMatchesMention(item, ref));
}

/** The link, when all rows agree on it. An address is never built or guessed. */
function knownLink({ rows }: Known): WorkItemRead {
  const [url, ...others] = new Set(rows().map((item) => item.url));
  const link = WorkItemLinkSchema.safeParse({ url });
  return link.success && !others.length ? link.data : null;
}

function details(
  kind: WorkItemDetails["kind"],
  body: string,
  item?: Pick<InboxItem, "title" | "state" | "url">,
): WorkItemDetails {
  return { kind, body, ...(item && { title: item.title, state: item.state, url: item.url }) };
}

async function readTracker(
  { provider, ref }: { provider: "jira" | "linear"; ref: string },
  cwd: string | null,
  signal: AbortSignal,
  known: Known,
): Promise<WorkItemDetails> {
  if (!/^[a-z][a-z\d_]*-\d+$/i.test(ref)) throw new Error("Invalid issue key");
  if (cwd) known.rows = () => savedRows(cwd, { provider, ref });
  // The search keeps out hidden Jira projects, so an item it does not find is never read.
  const item = (await searchWorkItemMentions("", [provider], ref, signal)).find((entry) =>
    workItemMatchesMention(entry, { provider, ref }),
  );
  // A stopped search answers with an empty list, which says nothing about the item.
  signal.throwIfAborted();
  // The search is newer than a saved row, so its answer counts even when it found nothing.
  known.rows = () => (item ? [item] : []);
  if (!item?.identifier || (provider === "linear" && !item.id))
    throw new Error("The issue was not found");
  const { body } =
    provider === "jira"
      ? await jiraIssueDetails(item.identifier)
      : await linearIssueDetails(item.id!);
  return details("issue", body, item);
}

async function readCodeHost(
  { provider, ref }: { provider: "gitlab" | "azuredevops"; ref: string },
  cwd: string,
  signal: AbortSignal,
  known: Known,
): Promise<WorkItemDetails> {
  const match = /^(?:(.+)([#!])|#?)(\d+)$/.exec(ref);
  const number = Number(match?.[3]);
  if (!match || !Number.isSafeInteger(number) || number <= 0)
    throw new Error("Invalid work item reference");
  const repo = await (provider === "gitlab" ? gitlabRepo(cwd) : azureDevOpsRepo(cwd));
  if (!repo || (match[1] && match[1].toLowerCase() !== repo.toLowerCase()))
    throw new Error("The item is not in this project's repository");
  signal.throwIfAborted();
  const own = { provider, ref: `${repo}${match[2] ?? "#"}${number}` };
  known.rows = () => savedRows(cwd, own);
  // The list has the title, state and link. It may lack closed items, so it may find nothing.
  const found = await searchWorkItemMentions(cwd, [provider], own.ref, signal).catch(
    (): InboxItem[] => [],
  );
  const items = found.filter((item) => workItemMatchesMention(item, own));
  if (items.length) known.rows = () => items;
  const kinds: ("issue" | "pr")[] =
    provider === "gitlab"
      ? [match[2] === "!" ? "pr" : "issue"]
      : items.length === 1 && items[0]!.kind === "pr"
        ? ["pr", "issue"]
        : ["issue", "pr"];
  let failure: unknown;
  for (const kind of kinds) {
    signal.throwIfAborted();
    try {
      const { body } = await (provider === "gitlab"
        ? gitlabWorkItemDetails(repo, kind, number)
        : azureDevOpsWorkItemDetails(repo, kind, number));
      return details(
        kind,
        body,
        items.find((item) => item.kind === kind),
      );
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/**
 * Reads the items a message names, for the Host: only this window has their sign-ins and knows
 * which Jira projects are hidden. Reads are always fresh, so a changed account never shows an
 * earlier account's text. An item that could not be read gives its link if that is already
 * known, else `null`. Without a project (`cwd`), no code host is read.
 */
export async function readMentionedWorkItems(
  refs: readonly DesktopWorkItemRef[],
  cwd: string | null,
  signal: AbortSignal,
): Promise<WorkItemRead[]> {
  return Promise.all(
    refs.map(({ provider, ref }) => {
      const known: Known = { rows: () => [] };
      return readWithDeadline<WorkItemRead>(() => {
        if (provider === "jira" || provider === "linear")
          return readTracker({ provider, ref }, cwd, signal, known);
        if (!cwd) throw new Error("A chat without a project has no repository");
        return readCodeHost({ provider, ref }, cwd, signal, known);
      }, signal).catch((error: unknown) => {
        console.warn("Could not read a mentioned work item", provider, error);
        return knownLink(known);
      });
    }),
  );
}
