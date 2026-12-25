import type { SocialAccount, SocialCampaign } from "../../model/social";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { draftFromCampaign, type ContentDraft } from "./contentDraft";

/**
 * A new unsaved post with the content of a saved one. Without the saved identity and variants the
 * editor creates a post instead of revising the original, in the project the owner picks there, and
 * a time that has passed is dropped.
 */
export function duplicateDraft(campaign: SocialCampaign, accounts: SocialAccount[]): ContentDraft {
  const now = wallClockNow();
  const {
    campaignId: _campaignId,
    revision: _revision,
    projectIds: _projectIds,
    saved: _saved,
    ...copy
  } = draftFromCampaign(campaign, accounts);
  const ahead = (value: string | undefined) => !!value && new Date(value).getTime() > now;
  const later = copy.when === "later" && ahead(copy.scheduledAt);
  return {
    ...copy,
    when: later ? "later" : "now",
    scheduledAt: later ? copy.scheduledAt : "",
    platform: Object.fromEntries(
      Object.entries(copy.platform).map(([accountId, options]) => {
        const facebook = options.facebook;
        if (!facebook?.scheduledPublishAt || ahead(facebook.scheduledPublishAt))
          return [accountId, options];
        const { scheduledPublishAt: _past, ...rest } = facebook;
        return [accountId, { ...options, facebook: rest }];
      }),
    ),
  };
}
