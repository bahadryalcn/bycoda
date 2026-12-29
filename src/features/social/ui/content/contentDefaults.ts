import type { SocialSnapshot } from "../../model/social";
import { draftFromCampaign, emptyDraft, repeats, type ContentDraft } from "./contentDraft";
import { accountAvailability } from "./contentRules";
import { applySet, setOptions, type OptionFields } from "./contentSets";

/**
 * The only options a new post takes from the last one without being asked: what kind of post it
 * is, how it is handed over, who may react and how long it stays. Each is visible in the editor.
 * Whatever describes one post starts empty, so nothing about the last post is published again by
 * accident: people, places, communities and boards, titles, declarations and who can see it.
 */
const SAME_FOR_EVERY_POST = {
  youtube: ["format"],
  tiktok: ["mediaType", "mode", "allowComment", "allowDuet", "allowStitch"],
  snapchat: ["target", "locale", "storyTtl"],
  facebook: ["target"],
  instagram: ["format"],
} as const satisfies OptionFields;

/**
 * A new post, ready for the accounts of this project's newest post and the options that are the
 * same for every post, or for the only account that can take it.
 */
export function newPostDraft(
  snapshot: SocialSnapshot | undefined,
  projectId: string | undefined,
  base: ContentDraft = emptyDraft(),
): ContentDraft {
  if (!snapshot || !projectId) return base;
  const usable = new Set(
    snapshot.accounts
      .filter(
        (account) => !accountAvailability(account, { projectId, snapshot, draft: base }).disabled,
      )
      // X refuses the same post twice, so a repeating post never starts with it.
      .filter((account) => account.platform !== "x" || !repeats(base))
      .map((account) => account.id),
  );
  const newest = snapshot.campaigns
    .filter((campaign) => campaign.projectIds.includes(projectId))
    .reduce<(typeof snapshot.campaigns)[number] | undefined>(
      (latest, campaign) => (!latest || campaign.createdAt > latest.createdAt ? campaign : latest),
      undefined,
    );
  const last = newest && draftFromCampaign(newest, snapshot.accounts);
  const used = [...new Set(last?.accountIds)].filter((id) => usable.has(id));
  const accountIds = used.length ? used : usable.size === 1 ? [...usable] : [];
  if (!accountIds.length) return base;
  const platform = Object.fromEntries(
    accountIds.map((id) => [id, setOptions(last?.platform[id], SAME_FOR_EVERY_POST)]),
  );
  return applySet(base, { accountIds, platform }, usable, []);
}
