import type { LinkedWorkItem } from "../../src/features/sessions/model/session";
import { LinkedWorkItemSchema } from "../../src/shared/model/host-contracts/inbox-cards";
import { parseGithubWorkItemUrl } from "../../src/shared/lib/githubWorkItem";

/** A GitHub link whose parts all match its URL, so it cannot show one item and open another. */
export function readLinkedWorkItem(value: unknown): LinkedWorkItem {
  const item = LinkedWorkItemSchema.safeParse(value);
  const link = item.success ? parseGithubWorkItemUrl(item.data.url) : null;
  if (
    !item.success ||
    !link ||
    link.kind !== item.data.kind ||
    link.repo !== item.data.repo ||
    link.number !== item.data.number ||
    link.url !== item.data.url
  )
    throw new Error("Invalid linked work item");
  return item.data;
}
