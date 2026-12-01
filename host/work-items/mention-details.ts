import { z } from "zod";
import {
  DesktopWorkItemReadSchema,
  WorkItemReadSchema,
  type WorkItemDetails,
  type WorkItemMention,
  type WorkItemRead,
} from "../../src/features/inbox/model/workItemRefs";
import {
  workItemNumber,
  type WorkItemResult,
} from "../../src/shared/model/host-contracts/work-items";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import { REFERENCE_LIMITS } from "../sessions/message-references";

type DesktopRead = z.infer<typeof DesktopWorkItemReadSchema>;

export type WorkItemSources = {
  /** Reads one item of the project's own GitHub repository. */
  github(projectId: string, number: number, signal: AbortSignal): Promise<WorkItemResult>;
  /** Asks this computer's app. `waiting` turns false when nobody needs the answer any more. */
  desktop(input: DesktopRead, waiting: () => boolean): Promise<unknown>;
};

async function readGithub(
  ref: string,
  projectId: string,
  github: WorkItemSources["github"],
  signal: AbortSignal,
): Promise<WorkItemDetails | null> {
  const match = /^(?:(.+)#|#?)(\d+)$/.exec(ref);
  const number = workItemNumber.safeParse(Number(match?.[2]));
  if (!match || !number.success) return null;
  const item = (await github(projectId, number.data, signal)).items[0];
  // The reader uses the project's own repository, so another one's item is never given.
  if (!item || (match[1] && match[1].toLowerCase() !== item.repo.toLowerCase())) return null;
  const { kind, title, state, url, body = "" } = item;
  return { kind, title, state, url, body };
}

/**
 * Reads the items in the order given: GitHub items on this Host, the others through this
 * computer's app, which has their sign-ins. `project` is `null` for a chat without one, where no
 * code host is read. Each source fails on its own, and a late answer is dropped. `stop` tells the
 * sources that nobody needs the answer any more.
 */
export async function readMentionDetails(
  mentions: readonly WorkItemMention[],
  project: { id: string; cwd: string } | null,
  sources: WorkItemSources,
  stop: AbortSignal,
): Promise<WorkItemRead[]> {
  const found: WorkItemRead[] = mentions.map(() => null);
  const controller = new AbortController();
  const signal = AbortSignal.any([stop, controller.signal]);
  const bounded = <T>(read: Promise<T>) =>
    withTimeout(read, REFERENCE_LIMITS.workItemMs, "Work item details").catch((error: unknown) => {
      console.warn("Could not read the details of a mentioned work item:", error);
      return null;
    });
  const github = mentions.map(async ({ provider, ref }, index) => {
    if (provider !== "github" || !project) return;
    found[index] = await bounded(readGithub(ref, project.id, sources.github, signal));
  });
  const asked = mentions.flatMap(({ provider, ref }, index) => {
    if (!project && provider !== "jira" && provider !== "linear") return [];
    // One name the app would refuse must not cost the others their details.
    const item = DesktopWorkItemReadSchema.shape.items.element.safeParse({ provider, ref });
    return item.success ? [{ index, item: item.data }] : [];
  });
  const desktop = async () => {
    if (!asked.length) return;
    const input = { cwd: project?.cwd ?? null, items: asked.map(({ item }) => item) };
    const answer = await bounded(
      // `async` also turns an error thrown at once, such as an offline relay, into a rejection.
      (async () => sources.desktop(input, () => !signal.aborted))(),
    );
    const items = z.array(WorkItemReadSchema).safeParse(answer);
    // A list of another length cannot be matched to the mentions.
    if (!items.success || items.data.length !== asked.length) return;
    for (const [position, { index }] of asked.entries()) found[index] = items.data[position]!;
  };
  try {
    await Promise.all([...github, desktop()]);
  } finally {
    controller.abort();
  }
  return found;
}
