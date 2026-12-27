import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import type { SocialAccount, SocialJob } from "../../model/social";
import { schedulesOnPlatform } from "./contentSchedule";

const WEEK_MS = 7 * 24 * 60 * 60_000;

/** The platform already holds the post, so it goes out without this computer. */
function heldByPlatform(job: SocialJob, account: SocialAccount): boolean {
  const { youtube, facebook } = job.payload;
  return (
    schedulesOnPlatform(account) &&
    !!(youtube?.publishAt || (facebook && "scheduledPublishAt" in facebook))
  );
}

/** Posts of the next 7 days that this Host itself has to send. Accounts of other computers do not count. */
export function postsNeedingThisHost(
  jobs: SocialJob[],
  accounts: SocialAccount[],
  executorId: string | undefined,
  now: number,
): number {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const posts = new Set<string>();
  for (const job of jobs) {
    if (job.kind !== "publish" || job.followUp || job.status !== "queued") continue;
    if (job.scheduledAt <= now || job.scheduledAt >= now + WEEK_MS) continue;
    const account = byId.get(job.accountId);
    if (!account || (executorId && account.executorId && account.executorId !== executorId))
      continue;
    if (!heldByPlatform(job, account)) posts.add(job.campaignId ?? job.id);
  }
  return posts.size;
}

/** One line on the calendar while planned posts depend on this computer being on. */
export function OfflineRiskNotice({
  jobs,
  accounts,
  executorId,
  onOpenAccounts,
}: {
  jobs: SocialJob[];
  accounts: SocialAccount[];
  executorId?: string;
  onOpenAccounts: () => void;
}) {
  const now = useMinuteNow();
  const count = postsNeedingThisHost(jobs, accounts, executorId, now);
  if (!count) return null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <InlineMessage tone="neutral" live="off" icon={null}>
        {count === 1
          ? t("1 post in the next 7 days goes out only while this computer is on.")
          : t("{p0} posts in the next 7 days go out only while this computer is on.", {
              p0: formatNumber(count),
            })}
      </InlineMessage>
      <InfoPopover label={t("Posting while this computer is off")}>
        <span>
          {t(
            "bycoda on this computer sends these posts. If it is off or asleep at the planned time, they go out late, after it is back.",
          )}
        </span>
        <span>
          {t(
            "To post without it, run bycoda on a computer that is always on. Add that computer in Settings → Devices & sharing, connect the account there and plan the posts from it.",
          )}
        </span>
        <span>
          <Button variant="secondary" size="sm" onClick={onOpenAccounts}>
            {t("Open Accounts & Settings")}
          </Button>
        </span>
      </InfoPopover>
    </div>
  );
}
