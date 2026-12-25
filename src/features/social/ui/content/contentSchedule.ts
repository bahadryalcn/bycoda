import { t } from "../../../../shared/i18n";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import type { SocialAccount, SocialJob } from "../../model/social";

/** Only YouTube (publishAt) and Facebook (native schedule) hold a later post on the platform. */
export function schedulesOnPlatform(account: SocialAccount): boolean {
  return (
    account.connection !== "browser" &&
    (account.platform === "youtube" || account.platform === "facebook")
  );
}

/** One line naming the accounts whose later post is sent by bycoda at that time, else undefined. */
export function localScheduleHint(accounts: SocialAccount[]): string | undefined {
  const names = accounts.filter((account) => !schedulesOnPlatform(account)).map(({ name }) => name);
  return names.length
    ? t("{p0}: bycoda sends it, so it must be running then.", { p0: names.join(", ") })
    : undefined;
}

export type QuoteTarget = { id: string; label: string };

/** Posts bycoda published to an X account, newest first, for choosing a quote target. */
export function publishedXPosts(
  jobs: readonly SocialJob[],
  accountId: string,
  limit = 20,
): QuoteTarget[] {
  return jobs
    .filter(
      (job) =>
        job.accountId === accountId &&
        job.kind === "publish" &&
        job.status === "succeeded" &&
        !!job.platformId &&
        /^\d{1,19}$/.test(job.platformId),
    )
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
    .map((job) => ({
      id: job.platformId!,
      label: truncateGraphemes(job.payload.text.replace(/\s+/g, " ").trim(), 60) || job.platformId!,
    }));
}
