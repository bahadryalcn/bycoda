import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getLocale, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Sheet } from "../../../../shared/ui/Sheet";
import type { HostProject } from "../../../connections/public/protocol";
import { useRuleAccessConfirmation } from "../rules/RuleDialog";
import { activateRepeatProgram, repeatChanged } from "./contentPublish";
import { reviewAccountProblem, ReviewTarget } from "./ReviewTarget";
import { fileReviewReason, useReviewFiles } from "./ReviewAttachment";
import type { ContentDraft } from "./contentDraft";
import { occurrenceConflict } from "./postMoves";
import { draftFromProgram } from "./contentProgramDraft";
import { contentStateLabel } from "./ContentStatus";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { InlineError } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { ModalActions } from "../../../../shared/ui/Modal";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Text } from "../../../../shared/ui/Text";
import { accountName } from "../../model/socialAttention";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import {
  nextProgramPost,
  programGeneratesImage,
  programPostsLeft,
  type ProgramDetail,
} from "../../model/socialProgram";
import {
  programStepLabel,
  formatScheduledDate,
  programConfigFromProgram,
} from "../../model/socialProgramForm";
import { socialQueryScope } from "../../model/socialQuery";

type Props = {
  id: string;
  occurrenceId?: string;
  client: SocialClient;
  accounts: SocialAccount[] | undefined;
  projects?: readonly HostProject[];
  available: boolean;
  onChange: () => void;
  onClose: () => void;
  /** Reopens the post in the editor. Offered only for one the editor can hold completely. */
  onEdit?: (draft: ContentDraft) => void;
};

/** Resolve the selected post even on an older page, never substitute a different sample. */
export async function loadProgramReview(client: SocialClient, id: string, occurrenceId?: string) {
  let page = await client.request<ProgramDetail>("programs.status", { id });
  let before: number | undefined;
  while (
    occurrenceId &&
    page.nextBefore !== undefined &&
    (before === undefined || page.nextBefore < before) &&
    !page.occurrences.some((item) => item.id === occurrenceId)
  ) {
    before = page.nextBefore;
    page = await client.request<ProgramDetail>("programs.status", { id, before });
  }
  return page;
}

export function ContentProgramReview({
  id,
  occurrenceId,
  client,
  accounts,
  projects,
  available,
  onChange,
  onClose,
  onEdit,
}: Props) {
  const cache = useQueryClient();
  const confirmation = useRuleAccessConfirmation(accounts ?? [], projects, true);
  const filesFor = useReviewFiles();
  const key = [...socialQueryScope(client), "program-review", id, occurrenceId];

  const detail = useQuery({
    queryKey: key,
    queryFn: () => loadProgramReview(client, id, occurrenceId),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!available || data?.program.cancelled) return false;
      return data?.occurrences.some(
        (occurrence) =>
          (!occurrenceId || occurrence.id === occurrenceId) &&
          occurrence.programRevision === data.program.revision &&
          occurrence.targets.some(
            (target) => target.status === "generating" || target.status === "pending",
          ),
      )
        ? 2_000
        : false;
    },
  });
  const program = detail.data?.program;
  // One selected post may be on an older page, which does not hold the posts still to come.
  const upcoming = occurrenceId ? undefined : detail.data;
  const next = upcoming && nextProgramPost(upcoming, detail.dataUpdatedAt);
  const left = upcoming ? programPostsLeft(upcoming, detail.dataUpdatedAt) : Infinity;
  const previewFrom = next ?? program?.nextAt;
  const preview = useQuery({
    queryKey: [...key, "schedule", program?.revision, previewFrom],
    enabled: !!program && !program.cancelled,
    queryFn: () =>
      client.request<{ dates: number[] }>("programs.preview-schedule", {
        id,
        config: {
          ...programConfigFromProgram(program!),
          schedule: {
            ...program!.schedule,
            startsAt: previewFrom ?? program!.schedule.startsAt,
          },
        },
      }),
  });
  const firstSample =
    detail.data?.firstSample ??
    detail.data?.occurrences.find((occurrence) => occurrence.programRevision === program?.revision);
  const sample = occurrenceId
    ? detail.data?.occurrences.find((item) => item.id === occurrenceId)
    : firstSample;
  const historical = sample && sample.programRevision !== program?.revision;
  const nameOf = (accountId: string) => accountName(accounts, accountId) ?? t("Unknown account");
  const accountProblem =
    program &&
    reviewAccountProblem(accounts, [
      ...program.accountIds,
      ...(sample?.targets.flatMap((target) =>
        target.variant ? [target.accountId, target.variant.accountId] : [target.accountId],
      ) ?? []),
    ]);
  const [busy, setBusy] = useState("");
  const [failure, setFailure] = useState<{ title: string; detail?: string }>();
  const writing = useRef(false);
  const disabledReason = detail.isError
    ? t("Reload the repeating post before activating it.")
    : !available
      ? t("Could not reach this computer.")
      : busy
        ? t("Working…")
        : undefined;

  const change = (operation: string, input: Record<string, unknown>, errorTitle: string) => {
    if (writing.current || !available) return;
    if (accountProblem && (operation === "activate" || operation === "approve")) return;
    writing.current = true;
    setBusy(operation);
    setFailure(undefined);
    void (async () => {
      if (operation === "activate" || operation === "pause") {
        if (operation === "activate") {
          if (
            !program ||
            !(await activateRepeatProgram(
              client,
              program,
              (access) =>
                confirmation.allows(
                  access,
                  t("Turn on {p0}?", { p0: program.name }),
                  t("Allow and turn on"),
                ),
              firstSample,
            ))
          )
            return;
        } else await client.request("programs.pause", { id });
        onChange();
        onClose();
        return;
      }
      const next = await client.request<ProgramDetail>(`programs.${operation}`, { id, ...input });
      if (occurrenceId) await detail.refetch();
      else cache.setQueryData(key, next);
      onChange();
    })()
      .catch(async (cause: unknown) => {
        if (operation === "activate" && repeatChanged(cause)) {
          setFailure({
            title: t("The post or its access changed. Check the accounts and try again."),
          });
          onChange();
          await detail.refetch();
          return;
        }
        if (occurrenceConflict(cause)) {
          setFailure({
            title: t("This post changed. Review the updated version before trying again."),
          });
          await detail.refetch();
          return;
        }
        setFailure({
          title: errorTitle,
          detail: cause instanceof Error ? redactDiagnosticText(cause.message) : undefined,
        });
      })
      .finally(() => {
        writing.current = false;
        setBusy("");
      });
  };
  const outstanding =
    sample?.targets.filter((target) => target.status === "review" && !target.jobId) ?? [];
  const firstUnresolved =
    outstanding[0] ?? sample?.targets.find((target) => target.status === "failed");
  const ready =
    program?.approval.mode !== "semi" ||
    (!!firstSample?.targets.length &&
      firstSample.targets.every(
        (target) => target.variant && (target.status === "ready" || !!target.jobId),
      ));
  const activationReason =
    disabledReason ??
    accountProblem ??
    (detail.isError || preview.isError
      ? t("Reload the repeating post before activating it.")
      : !preview.data?.dates.length
        ? t("A schedule preview is required.")
        : !ready
          ? t("Approve the first sample for every account.")
          : undefined);
  const date = (at: number) => formatScheduledDate(getLocale(), program!.schedule.timeZone, at);
  const editable =
    onEdit && !occurrenceId && detail.data && accounts
      ? draftFromProgram(detail.data, accounts)
      : undefined;
  const footer = (
    <ModalActions>
      <Button
        variant="ghost"
        onClick={onClose}
        disabled={!!busy}
        disabledReason={busy ? t("Working…") : undefined}
      >
        {t("Close")}
      </Button>
      {editable ? (
        <Button
          variant="secondary"
          disabled={!!disabledReason}
          disabledReason={disabledReason}
          onClick={() => {
            onClose();
            onEdit!(editable);
          }}
        >
          {t("Edit")}
        </Button>
      ) : null}
      {program &&
      !program.cancelled &&
      (!occurrenceId || (program.enabled && sample && !historical)) ? (
        program.enabled ? (
          <Button
            variant="secondary"
            disabled={!!disabledReason}
            disabledReason={disabledReason}
            onClick={() => change("pause", {}, t("Could not pause the repeating post."))}
          >
            {t("Pause repeating post")}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={!!activationReason}
            disabledReason={busy ? disabledReason : undefined}
            onClick={() => change("activate", {}, t("Could not activate the repeating post."))}
          >
            {t("Activate repeating post")}
          </Button>
        )
      ) : null}
    </ModalActions>
  );

  return (
    <Sheet
      title={program?.name ?? t("Repeating posts")}
      onClose={() => {
        if (!writing.current) onClose();
      }}
      footer={
        <div className="flex flex-col gap-2">
          {accountProblem ? (
            <InlineError
              retry={{
                label: t("Reload"),
                onRetry: () => {
                  onChange();
                  void detail.refetch();
                },
              }}
            >
              {accountProblem}
            </InlineError>
          ) : program &&
            !program.enabled &&
            !program.cancelled &&
            !occurrenceId &&
            activationReason &&
            !busy &&
            !detail.error &&
            !preview.error ? (
            <Text size="secondary">{activationReason}</Text>
          ) : null}
          {footer}
        </div>
      }
    >
      {detail.isPending ? (
        <SkeletonList label={t("Loading…")} rows={3} lines={1} density="compact" trailing="text" />
      ) : null}
      {detail.error ? (
        <InlineError
          details={redactDiagnosticText(detail.error.message)}
          retry={{ onRetry: () => void detail.refetch().catch(() => undefined) }}
        >
          {t("Could not load the repeating post.")}
        </InlineError>
      ) : null}
      {program ? (
        <>
          <div className="flex min-w-0 flex-col gap-3">
            {occurrenceId && sample ? (
              <Text size="body" weight="medium">
                {date(sample.scheduledAt)} · {program.schedule.timeZone}
              </Text>
            ) : null}
            {outstanding.length && !historical && !program.cancelled ? (
              <Text size="secondary">
                {t("Accounts awaiting approval: {p0}", { p0: outstanding.length })}
              </Text>
            ) : null}
            <DescriptionList size="sm">
              <DescriptionItem term={t("Status")}>
                {program.cancelled ? t("Cancelled") : program.enabled ? t("Active") : t("Paused")}
              </DescriptionItem>
              <DescriptionItem term={t("Target accounts")}>
                {program.accountIds.map(nameOf).join(", ")}
              </DescriptionItem>
              <DescriptionItem term={t("Approval")}>
                {program.approval.mode === "automatic"
                  ? t("By itself")
                  : program.approval.mode === "semi"
                    ? t("Review first sample")
                    : t("Review each post")}
              </DescriptionItem>
              <DescriptionItem term={t("Time zone")}>{program.schedule.timeZone}</DescriptionItem>
              {next !== undefined && !program.cancelled ? (
                <DescriptionItem term={t("Next post")}>{date(next)}</DescriptionItem>
              ) : null}
              <DescriptionItem term={t("Total posts")}>
                {program.totalPosts ?? t("Unlimited")}
              </DescriptionItem>
            </DescriptionList>
            {preview.isLoading ? (
              <SkeletonList label={t("Loading…")} heading rows={3} lines={1} density="compact" />
            ) : null}
            {preview.error ? (
              <InlineError
                details={redactDiagnosticText(preview.error.message)}
                retry={{ onRetry: () => void preview.refetch().catch(() => undefined) }}
              >
                {t("Could not load the schedule preview.")}
              </InlineError>
            ) : null}
            {left && preview.data?.dates.length ? (
              <Disclosure summary={t("Schedule preview")}>
                <Text as="ul" size="secondary">
                  {preview.data.dates.slice(0, left).map((at) => (
                    <li key={at}>{date(at)}</li>
                  ))}
                </Text>
              </Disclosure>
            ) : null}
            {occurrenceId && !sample ? (
              <Text size="secondary">{t("This scheduled post is no longer available.")}</Text>
            ) : null}
            {historical ? (
              <Text size="secondary">{t("This post belongs to an earlier version.")}</Text>
            ) : null}
            {sample && !sample.targets.length && occurrenceId ? (
              <Text size="secondary">{t("No accounts to review for this post.")}</Text>
            ) : null}
            {(
              occurrenceId
                ? !!sample
                : !program.enabled && !program.cancelled && program.approval.mode === "semi"
            ) ? (
              <>
                <SectionLabel as="h3">
                  {occurrenceId ? t("Scheduled post") : t("First sample")}
                </SectionLabel>
                {sample && !occurrenceId ? (
                  <Text as="p" size="secondary">
                    {date(sample.scheduledAt)}
                  </Text>
                ) : null}
                {!occurrenceId &&
                (!sample?.targets.length ||
                  sample.targets.some((target) => target.status === "pending")) ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busy === "generate"}
                    loadingLabel={t("Generating…")}
                    disabled={!!disabledReason}
                    disabledReason={disabledReason}
                    onClick={() => change("generate", {}, t("Could not prepare the sample."))}
                  >
                    {t("Generate sample")}
                  </Button>
                ) : null}
                {sample?.targets.map((target) => {
                  const files =
                    target.variant &&
                    filesFor({ occurrenceId: sample.id }, sample.revision, target.variant);
                  const steps =
                    programGeneratesImage(program, target.accountId) &&
                    !target.variant?.media.length
                      ? program.approval.steps.filter(
                          (step) => step === "text" || step === "schedule",
                        )
                      : program.approval.steps;
                  const editable =
                    !historical && !program.cancelled && !target.jobId && !detail.isError;
                  const status =
                    target.status === "pending"
                      ? t("Pending")
                      : target.status === "generating"
                        ? t("Generating…")
                        : target.status === "ready"
                          ? t("Ready")
                          : contentStateLabel(target.status);
                  return (
                    <Disclosure
                      key={target.accountId + ":" + target.status}
                      summary={nameOf(target.accountId) + " · " + status}
                      defaultOpen={target === firstUnresolved}
                    >
                      <div className="flex min-w-0 flex-col gap-2">
                        {target.variant && files ? (
                          <>
                            <ReviewTarget
                              client={client}
                              accounts={accounts}
                              variant={{ ...target.variant, scheduledAt: sample.scheduledAt }}
                              files={files}
                            />
                            {editable && target.status === "review" ? (
                              <Text size="secondary">
                                {steps
                                  .filter(
                                    (step) => step !== "image" || target.variant?.media.length,
                                  )
                                  .map(programStepLabel)
                                  .join(", ")}
                              </Text>
                            ) : null}
                          </>
                        ) : null}
                        {target.status === "generating" ? (
                          <LoadingText>{t("Working…")}</LoadingText>
                        ) : null}
                        {target.error ? (
                          <InlineError details={redactDiagnosticText(target.error)}>
                            {t("Could not prepare the sample.")}
                          </InlineError>
                        ) : null}
                        {(target.status === "failed" ||
                          (target.status === "review" && !target.variant)) &&
                        editable ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={!!disabledReason}
                            disabledReason={disabledReason}
                            onClick={() =>
                              change(
                                "regenerate",
                                {
                                  occurrenceId: sample.id,
                                  accountId: target.accountId,
                                  expectedRevision: sample.revision,
                                },
                                t("Could not prepare the sample."),
                              )
                            }
                          >
                            {t("Try again")}
                          </Button>
                        ) : null}
                        {files?.blocked && target.status === "review" && editable ? (
                          <Text size="secondary">{fileReviewReason()}</Text>
                        ) : null}
                        {target.variant && target.status === "review" && editable ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={!!disabledReason || !!accountProblem || files?.blocked}
                            disabledReason={
                              disabledReason ??
                              accountProblem ??
                              (files?.blocked ? fileReviewReason() : undefined)
                            }
                            onClick={() =>
                              !files?.blocked &&
                              change(
                                "approve",
                                {
                                  occurrenceId: sample.id,
                                  accountId: target.accountId,
                                  expectedRevision: sample.revision,
                                  steps,
                                  confirm: true,
                                },
                                t("Could not approve the sample."),
                              )
                            }
                          >
                            {occurrenceId ? t("Approve post") : t("Approve sample")}
                          </Button>
                        ) : null}
                      </div>
                    </Disclosure>
                  );
                })}
              </>
            ) : null}
          </div>
        </>
      ) : null}
      {failure ? <InlineError details={failure.detail}>{failure.title}</InlineError> : null}
      {confirmation.dialog}
    </Sheet>
  );
}
