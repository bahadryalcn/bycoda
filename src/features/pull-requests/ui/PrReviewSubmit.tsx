import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useFormat, useT, type t as appT } from "../../../shared/i18n";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import {
  PULL_REQUEST_CONFIRM,
  type PullRequestDetail,
  type ReviewVerdict,
} from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { CountBadge } from "../../../shared/ui/CountBadge";
import { Heading } from "../../../shared/ui/Heading";
import { Eye } from "../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Popover } from "../../../shared/ui/Popover";
import { Text } from "../../../shared/ui/Text";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { toast } from "../../../shared/ui/ToastRegion";
import { useReviewDraft } from "../hooks/useReviewDraft";
import { pullRequestErrorMessage } from "../model/prErrors";
import { pullRequestRequest } from "../model/pullRequestClient";
import { pullRequestKeys } from "../model/pullRequestQueries";

const HEAD_SHA = /^[0-9a-f]{40}$/i;

/** Why `verdict` cannot be sent yet, or null when it can. */
export function reviewBlocker(
  verdict: ReviewVerdict,
  input: { body: string; lineComments: number; didAuthor: boolean },
  t: typeof appT,
): string | null {
  if (verdict !== "comment" && input.didAuthor)
    return t("You cannot approve or request changes on your own pull request.");
  if (verdict === "request-changes" && !input.body.trim())
    return t("Describe the changes you are requesting.");
  if (verdict === "comment" && !input.body.trim() && input.lineComments === 0)
    return t("Write a comment or add comments on lines.");
  return null;
}

/**
 * The header's Review button, on every tab, and the form it opens: Comment, Approve or Request
 * changes on the head the panel shows, with the review comments written on lines in the Code tab
 * (counted on the button). The Host refuses the review when new commits arrived; closing the form
 * or a failed review keeps the text and the draft.
 */
export function PrReviewSubmit({ cwd, detail }: { cwd: string; detail: PullRequestDetail }) {
  const t = useT();
  const { formatNumber } = useFormat();
  const { confirm, dialog } = useConfirm();
  const queryClient = useQueryClient();
  const canReview = detail.capabilities.review && detail.state === "open";
  const review = useReviewDraft(cwd, detail.ref, detail.headSha, canReview);
  const [typed, setTyped] = useState<string | null>(null);
  const [sending, setSending] = useState<ReviewVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!canReview) return null;

  const draft = review.draft;
  const body = typed ?? draft?.body ?? "";
  const lineComments = draft && !review.outdated ? draft.comments : [];
  const staleComments = review.outdated && draft ? draft.comments.length : 0;
  // Until the stored draft is read, a review would leave its comments on lines behind.
  const draftRead = review.query.isSuccess;
  const blocked = !HEAD_SHA.test(detail.headSha)
    ? t("Refresh the pull request, then try again.")
    : !draftRead
      ? review.query.isError
        ? t("Could not load the review draft.")
        : t("Loading the review draft…")
      : staleComments > 0
        ? t("Re-apply or discard the review comments from before the last push on the Code tab.")
        : null;

  const keepBody = () => {
    // Saving before the stored draft is read would replace its comments on lines.
    if (!draftRead || typed === null || typed === (draft?.body ?? "")) return;
    review.save({
      headSha: draft?.headSha ?? detail.headSha,
      body: typed,
      comments: draft?.comments ?? [],
      ...(draft?.verdict ? { verdict: draft.verdict } : {}),
    });
  };

  const close = () => {
    keepBody();
    setOpen(false);
  };

  const submit = async (verdict: ReviewVerdict) => {
    if (sending) return;
    setSending(verdict);
    setError(null);
    try {
      const result = await pullRequestRequest(cwd, "pullRequests.review.submit", {
        ref: detail.ref,
        expectedHeadSha: detail.headSha,
        verdict,
        body: body.trim(),
        ...(lineComments.length > 0 ? { comments: [...lineComments] } : {}),
        confirm: PULL_REQUEST_CONFIRM.review,
      });
      // The Host clears the draft only when no newer edits arrived while sending.
      void queryClient
        .invalidateQueries({ queryKey: pullRequestKeys.part(cwd, "draft", detail.ref) })
        .catch(() => {});
      setTyped(null);
      setOpen(false);
      toast.show({
        tone: "success",
        message: t("Review submitted"),
        ...(result.url
          ? { action: { label: t("Open on GitHub"), onClick: () => openUrlSafely(result.url!) } }
          : {}),
      });
    } catch (cause) {
      setError(pullRequestErrorMessage(cause, t));
      // A form closed while sending comes back with the reason and the kept text.
      setOpen(true);
    } finally {
      setSending(null);
      // Reviewers, the review decision and the conversation changed, or the head moved.
      for (const part of ["detail", "activity"] as const)
        void queryClient
          .invalidateQueries({ queryKey: pullRequestKeys.part(cwd, part, detail.ref) })
          .catch(() => {});
    }
  };

  // A verdict is public and settles the review state; a plain comment is sent at once.
  const start = (verdict: ReviewVerdict) => {
    if (verdict === "comment") return void submit(verdict);
    const approve = verdict === "approve";
    void confirm({
      title: approve ? t("Approve this pull request?") : t("Request changes?"),
      message: approve
        ? t("Your approval is published on GitHub for the reviewed head.")
        : t("Your review is published on GitHub and asks for changes before merging."),
      confirmLabel: approve ? t("Approve") : t("Request changes"),
      tone: "neutral",
      details: t("Reviewed head: {p0}", { p0: detail.headSha.slice(0, 7) }),
    })
      .then((confirmed) => {
        if (confirmed) void submit(verdict);
      })
      .catch(() => {});
  };

  const action = (verdict: ReviewVerdict) => {
    const reason =
      blocked ??
      reviewBlocker(
        verdict,
        { body, lineComments: lineComments.length, didAuthor: detail.viewer.didAuthor },
        t,
      );
    return {
      type: "button",
      disabled: !!reason || (!!sending && sending !== verdict),
      // The failed draft read has its own line below; the button does not say it twice.
      disabledReason: reason && !review.query.isError ? reason : undefined,
      loading: sending === verdict,
      "aria-haspopup": verdict === "comment" ? undefined : "dialog",
      "data-pr-review-verdict": verdict,
      onClick: () => start(verdict),
    } as const;
  };

  const pendingComments = lineComments.length + staleComments;
  return (
    <>
      <Button
        ref={trigger}
        variant="secondary"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        loading={!!sending && !open}
        startIcon={<Eye className="icon-sm" strokeWidth={1.5} />}
        data-pr-review-open
        onClick={() => (open ? close() : setOpen(true))}
      >
        {t("Review")}
        {pendingComments > 0 ? <CountBadge count={pendingComments} /> : null}
      </Button>
      {open ? (
        <Popover
          anchor={trigger}
          align="end"
          width={440}
          kind="dialog"
          variant="panel"
          flow="scroll"
          initialFocus="textarea"
          aria-label={t("Review changes")}
          className="flex min-w-0 flex-col gap-2"
          data-pr-review
          onDismiss={close}
        >
          <Heading size="section" level={2}>
            {t("Review changes")}
          </Heading>
          <TextareaField
            hideLabel
            label={t("Review comment")}
            placeholder={t("Leave a comment…")}
            autosize
            minRows={4}
            maxRows={12}
            value={body}
            onChange={(event) => setTyped(event.target.value)}
            onBlur={keepBody}
            className="w-full"
          />
          {lineComments.length > 0 ? (
            <Text size="caption" tone="secondary" className="tabular-nums">
              {t("Comments on lines: {p0}", { p0: formatNumber(lineComments.length) })}
            </Text>
          ) : null}
          {review.query.isError ? (
            <InlineError
              details={pullRequestErrorMessage(review.query.error, t)}
              retry={{ onRetry: () => void review.query.refetch() }}
            >
              {t("Could not load the review draft.")}
            </InlineError>
          ) : null}
          {blocked && staleComments > 0 ? (
            <InlineMessage tone="warning">{blocked}</InlineMessage>
          ) : null}
          {error ? (
            <InlineError details={error}>{t("Could not submit the review.")}</InlineError>
          ) : null}
          <div className="flex flex-wrap justify-end gap-1.5">
            <Button size="sm" variant="secondary" {...action("comment")}>
              {t("Comment")}
            </Button>
            <Button size="sm" variant="secondary" {...action("request-changes")}>
              {t("Request changes")}
            </Button>
            <Button size="sm" variant="primary" {...action("approve")}>
              {t("Approve")}
            </Button>
          </div>
          {dialog}
        </Popover>
      ) : null}
    </>
  );
}
