/** Work-item mention contract for the chat composer and the Host's reads through this window. */
export type { InboxItem, InboxProvider } from "../model/githubTasks";
export { WorkItemSearchError, searchWorkItemMentions } from "../model/workItemMentionSearch";
export { InboxProviderMark } from "../ui/InboxProviderMark";
export {
  WORK_ITEM_ALIASES,
  providerForAlias,
  parseWorkItemQuery,
  workItemAliasHints,
  workItemMentionToken,
  findWorkItemMentions,
  rankWorkItemMentions,
  connectedWorkItemProviders,
  workItemMentionCandidates,
  searchWorkItemMentionCandidates,
  type WorkItemMentionSearchResult,
  peekWorkItemMentionCandidates,
  mergeWorkItemMentionCandidates,
  type WorkItemMention,
} from "../model/workItemMentions";
export { readMentionedWorkItems } from "../model/workItemMentionDetails";
export {
  lookupWorkItemMention,
  parseWorkItemMentionToken,
  peekWorkItemMention,
  rememberWorkItemMention,
} from "../model/workItemMentionLookup";
export { requestInboxItem, subscribeInboxItemRequests } from "../model/inboxItemRequest";
