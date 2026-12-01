import type { InboxItem } from "./githubTasks";
import { azureDevOpsRepo, azureDevOpsWorkItemDetails } from "./azureDevOps";
import { gitlabRepo, gitlabWorkItemDetails } from "./gitlab";
import { jiraIssueDetails } from "./jira";
import { linearIssueDetails } from "./linear";
import { workItemMatchesMention } from "./workItemMentionLookup";
import { readWithDeadline, searchWorkItemMentions } from "./workItemMentionSearch";
import type { DesktopWorkItemRef, WorkItemDetails } from "./workItemRefs";

function details(
  kind: WorkItemDetails["kind"],
  body: string,
  item?: Pick<InboxItem, "title" | "state" | "url">,
): WorkItemDetails {
  return { kind, body, ...(item && { title: item.title, state: item.state, url: item.url }) };
}

async function readTracker(
  { provider, ref }: { provider: "jira" | "linear"; ref: string },
  signal: AbortSignal,
): Promise<WorkItemDetails> {
  if (!/^[a-z][a-z\d_]*-\d+$/i.test(ref)) throw new Error("Invalid issue key");
  // The search keeps out hidden Jira projects, so an item it does not find is never read.
  const item = (await searchWorkItemMentions("", [provider], ref, signal)).find((entry) =>
    workItemMatchesMention(entry, { provider, ref }),
  );
  if (!item?.identifier || (provider === "linear" && !item.id))
    throw new Error("The issue was not found");
  signal.throwIfAborted();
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
  // The list has the title, state and link. It may lack closed items, so it may find nothing.
  const found = await searchWorkItemMentions(cwd, [provider], own.ref, signal).catch(
    (): InboxItem[] => [],
  );
  const items = found.filter((item) => workItemMatchesMention(item, own));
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
 * earlier account's text. `null` stands for an item that could not be read. Without a project
 * (`cwd`), no code host is read.
 */
export async function readMentionedWorkItems(
  refs: readonly DesktopWorkItemRef[],
  cwd: string | null,
  signal: AbortSignal,
): Promise<(WorkItemDetails | null)[]> {
  return Promise.all(
    refs.map(({ provider, ref }) =>
      readWithDeadline(() => {
        if (provider === "jira" || provider === "linear")
          return readTracker({ provider, ref }, signal);
        if (!cwd) throw new Error("A chat without a project has no repository");
        return readCodeHost({ provider, ref }, cwd, signal);
      }, signal).catch((error: unknown) => {
        console.warn("Could not read a mentioned work item", provider, error);
        return null;
      }),
    ),
  );
}
