import { openExternal } from "../../../../platform/tauri/openExternal";
import { formatDate, t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { ExternalLink } from "../../../../shared/ui/icons";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Surface } from "../../../../shared/ui/Surface";
import type { CampaignVariant, SocialAccount, SocialJob } from "../../model/social";
import { PlatformMark } from "../common/PlatformIcon";
import type { ContentState } from "./ContentStatus";
import { DeliveryState } from "./DeliveryState";

export type InspectorTarget = {
  key: string;
  variant: CampaignVariant;
  account?: SocialAccount;
  job?: SocialJob;
  state: ContentState;
  /** Still queued although its time has passed. */
  late: boolean;
};

const isHttpUrl = (value: string | undefined): value is string =>
  typeof value === "string" && /^https?:\/\//i.test(value.trim());

/** Every account of the post with its delivery state, and why a due post has not gone out. */
export function InspectorTargets({ targets }: { targets: InspectorTarget[] }) {
  const lateTimes = targets.flatMap((row) => (row.late && row.job ? [row.job.scheduledAt] : []));
  return (
    <Surface variant="card" padding="md" as="section" className="flex min-w-0 flex-col gap-2">
      <SectionLabel as="h3">{t("Targets & delivery")}</SectionLabel>
      {lateTimes.length ? (
        <InlineMessage tone="warning" live="off">
          {t(
            "This post was due {p0} and has not gone out. It goes out when the computer that sends it is on and sending is allowed.",
            {
              p0: formatDate(Math.min(...lateTimes), {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              }),
            },
          )}
        </InlineMessage>
      ) : null}
      <DescriptionList size="sm">
        {targets.map(({ key, variant, account, job, state, late }) => {
          const url = job?.url;
          return (
            <DescriptionItem
              key={key}
              term={
                <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                  {account ? <PlatformMark platform={account.platform} size="xs" /> : null}
                  <span>{account?.name ?? variant.accountId}</span>
                </span>
              }
            >
              <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                <DeliveryState state={state} late={late} size="caption" />
                {job?.delivery ? (
                  <Badge size="xs" tone={job.delivery.status === "failed" ? "danger" : "success"}>
                    {job.delivery.status}
                  </Badge>
                ) : null}
                {isHttpUrl(url) ? (
                  <Button
                    variant="link"
                    size="xs"
                    endIcon={<ExternalLink className="icon-xs" aria-hidden />}
                    onClick={() => void openExternal(url).catch(() => undefined)}
                  >
                    {t("Open post")}
                  </Button>
                ) : null}
              </span>
            </DescriptionItem>
          );
        })}
      </DescriptionList>
    </Surface>
  );
}
