import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Heading } from "../../../../shared/ui/Heading";
import { ArrowLeft } from "../../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { Text } from "../../../../shared/ui/Text";
import type { SocialAccount, SocialCampaign, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { focusInspectorBack } from "./PostInspector";
import { reviewAccountProblem, ReviewTarget } from "./ReviewTarget";
import { fileReviewReason, useReviewFiles } from "./ReviewAttachment";
import { kitErrorText } from "./useContentKit";

export function isHeldPost(job: SocialJob, id: string) {
  return (
    job.status === "review" &&
    job.reviewReason === "awaiting_approval" &&
    (job.campaignId === id ||
      (job.followUp?.source.kind === "first-comment" && job.followUp.source.campaignId === id))
  );
}

type Preview = { campaign: SocialCampaign; targets?: { approved?: boolean }[] };
type Props = {
  id: string;
  client: SocialClient;
  accounts: SocialAccount[] | undefined;
  offline: boolean;
  onBack: () => void;
  onChanged: () => void;
  onDetails?: () => void;
};

/** Approval releases the entire campaign, including first comments, regardless of the entry account. */
export function CampaignApproval({
  id,
  client,
  accounts,
  offline,
  onBack,
  onChanged,
  onDetails,
}: Props) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  const [changed, setChanged] = useState(false);
  const [failure, setFailure] = useState<string>();
  const preview = useQuery({
    queryKey: [...socialQueryScope(client), "campaign-approval", id],
    queryFn: async () => {
      const result = await client.request<Preview>("campaigns.preview", { id });
      if (
        result.campaign?.id !== id ||
        !Number.isSafeInteger(result.campaign.revision) ||
        !result.campaign.variants.length
      )
        throw new Error("Incomplete post preview");
      return result;
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const campaign = preview.data?.campaign;
  const filesFor = useReviewFiles();
  const files =
    campaign?.variants.map((v) => filesFor({ campaignId: id }, campaign.revision, v)) ?? [];
  const blocked = files.some((item) => item.blocked);
  const destinations = [...new Set(campaign?.variants.map((v) => v.accountId))];
  const count = destinations.length;
  const accountProblem = reviewAccountProblem(accounts, destinations);
  const done =
    approved ||
    (!!preview.data?.targets?.length && preview.data.targets.every((target) => target.approved));
  const approve = async () => {
    if (
      !campaign ||
      accountProblem ||
      blocked ||
      done ||
      offline ||
      lock.current ||
      preview.isFetching ||
      preview.isError
    )
      return;
    lock.current = true;
    setBusy(true);
    setFailure(undefined);
    setChanged(false);
    try {
      await client.request("campaigns.approveReviewed", {
        id,
        expectedRevision: campaign.revision,
      });
      setApproved(true);
      onChanged();
    } catch (cause) {
      // A refusal or lost response never replays approval. Re-read before offering another decision.
      const latest = await preview.refetch();
      if (latest.data && latest.data.campaign.revision !== campaign.revision) setChanged(true);
      else setFailure(kitErrorText(cause));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="content-inspector min-h-0 overflow-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
        <header className="flex flex-wrap items-center gap-2">
          <Button
            ref={focusInspectorBack}
            variant="ghost"
            size="sm"
            startIcon={<ArrowLeft className="icon-sm rtl:-scale-x-100" aria-hidden />}
            onClick={onBack}
          >
            {t("Back")}
          </Button>
          <Heading size="section">{campaign?.name ?? t("Review post")}</Heading>
          {onDetails ? (
            <Button variant="ghost" size="sm" className="ms-auto" onClick={onDetails}>
              {t("Details")}
            </Button>
          ) : null}
        </header>
        {preview.isError ? (
          <InlineError
            details={kitErrorText(preview.error)}
            retry={{ label: t("Try again"), onRetry: () => void preview.refetch() }}
          >
            {t("Could not load the post for review.")}
          </InlineError>
        ) : !campaign || preview.isFetching ? (
          <LoadingText>{t("Loading post…")}</LoadingText>
        ) : (
          <>
            {done ? (
              <InlineMessage tone="success">{t("Post approved.")}</InlineMessage>
            ) : accountProblem ? (
              <InlineError
                retry={{
                  label: t("Reload"),
                  onRetry: () => {
                    onChanged();
                    void preview.refetch();
                  },
                }}
              >
                {accountProblem}
              </InlineError>
            ) : (
              <Text tone="secondary" size="secondary">
                {t(
                  "Approval releases all held posts and first comments for the accounts below. They may go out immediately.",
                )}
              </Text>
            )}
            {changed ? (
              <InlineMessage tone="warning">
                {t("Review the updated post before approving.")}
              </InlineMessage>
            ) : null}
            {failure && !done ? (
              <InlineError details={failure}>{t("Could not confirm approval.")}</InlineError>
            ) : null}
            {campaign.variants.map((variant, index) => (
              <ReviewTarget
                key={index}
                variant={variant}
                files={files[index]}
                client={client}
                accounts={accounts}
              />
            ))}
            {!done ? (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {blocked ? <Text size="secondary">{fileReviewReason()}</Text> : null}
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={offline || busy || !!accountProblem || blocked}
                  disabledReason={
                    offline
                      ? t("Wait until this computer is online.")
                      : (accountProblem ?? (blocked ? fileReviewReason() : undefined))
                  }
                  onClick={() => void approve()}
                >
                  {count === 1
                    ? t("Approve for 1 account")
                    : t("Approve for {p0} accounts", { p0: count })}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
