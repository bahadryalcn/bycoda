import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import {
  PULL_REQUEST_LIMITS,
  type PullRequestDetail,
  type PullRequestDiff,
  type PullRequestRef,
  type ReviewDraftComment,
} from "../../../shared/model/host-contracts/pull-requests";
import { Alert } from "../../../shared/ui/Alert";
import { Badge } from "../../../shared/ui/Badge";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { InlineError } from "../../../shared/ui/InlineError";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Text } from "../../../shared/ui/Text";
import { toast } from "../../../shared/ui/ToastRegion";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { parsePrPatch } from "../../source-control/public/prDiff";
import { usePullRequestActivity } from "../hooks/usePullRequestActivity";
import { usePullRequestDiff } from "../hooks/usePullRequestDiff";
import { usePullRequestFilesViewed } from "../hooks/usePullRequestFilesViewed";
import { useReviewDraft } from "../hooks/useReviewDraft";
import { pullRequestErrorMessage } from "../model/prErrors";
import { commentableLines, reapplyDraft } from "../model/reviewDraft";
import { viewedRange, type ViewedState } from "../model/viewedFiles";
import { PrCommitSelect } from "./PrCommitSelect";
import { PrLineCommentDrafts, type PrLineComments } from "./PrLineCommentDrafts";

/** What the diff reader receives: the changes to show and the review controls on them. */
export type PrCodeView = {
  diff: PullRequestDiff;
  /** The "Viewed" mark at the end of each file's header. */
  fileAccessory?: (file: { path: string }) => ReactNode;
  /** Review comments on lines; absent while a single commit or an outdated draft is shown. */
  lineComments?: PrLineComments;
};

type Props = {
  cwd: string;
  pullRequest: PullRequestRef;
  /** Undefined while the first read runs; viewed marks and review comments wait for it. */
  detail: PullRequestDetail | undefined;
  /** Whole files instead of hunks. */
  fullContext: boolean;
  /** Renders the diff reader (the owner's, so GitLab and Azure share it) with this tab's controls. */
  renderDiff: (code: PrCodeView) => ReactNode;
};

/**
 * The Code tab: all commits or one, GitHub's per-file "Viewed" marks (shift-click marks a range),
 * and review comments on lines kept as a Host draft bound to the head they were written on.
 */
export function PrCodeTab({ cwd, pullRequest, detail, fullContext, renderDiff }: Props) {
  const t = useT();
  const { formatNumber } = useFormat();
  const [picked, setPicked] = useState<string | null>(null);
  const activity = usePullRequestActivity(cwd, pullRequest);
  const commits = activity.data?.commits ?? [];
  // A force push can take the chosen commit away; the tab then shows every commit again.
  const commit = picked && commits.some((entry) => entry.oid === picked) ? picked : null;
  if (picked && activity.data && !commit) setPicked(null);

  const all = usePullRequestDiff(cwd, pullRequest, { fullContext });
  const one = usePullRequestDiff(cwd, pullRequest, {
    commit: commit ?? undefined,
    fullContext,
    enabled: !!commit,
  });
  const shown = commit ? one : all;
  // GitHub takes review comments only on lines of the regular diff; whole files show more.
  const hunkDiff = usePullRequestDiff(cwd, pullRequest, { enabled: fullContext });
  const hunks = fullContext ? hunkDiff : all;
  const hunkFiles = hunks.data ? parsePrPatch(hunks.data.patch) : null;
  // The head the review is sent for, so drafts bind to the same commit as the submit.
  const head = detail?.headSha;

  const viewedEnabled = !!detail?.capabilities.filesViewed;
  const viewed = usePullRequestFilesViewed(cwd, pullRequest, viewedEnabled);
  const counted = viewed.statesFor(all.data?.files.map((file) => file.path) ?? []);
  const shownStates = viewed.statesFor(shown.data?.files.map((file) => file.path) ?? []).states;
  const order = [...shownStates.keys()];
  // The last plain click; a shift-click marks every file from it to the clicked one.
  const anchor = useRef<string | null>(null);
  const toggleViewed = (path: string, next: boolean, range: boolean) => {
    const paths = range ? viewedRange(order, anchor.current, path) : [path];
    if (!range) anchor.current = path;
    viewed.setViewed(paths, next);
  };

  const canReview = !!detail?.capabilities.review && detail.state === "open";
  const review = useReviewDraft(cwd, pullRequest, head, canReview);
  const draft = review.draft;
  // A draft without comments moves to the new head with the next edit; nothing is lost.
  const stale = review.outdated && !!draft && draft.comments.length > 0;
  const comments = draft && !review.outdated ? draft.comments : [];
  const writeComments = (next: ReviewDraftComment[]) => {
    if (!head) return;
    review.save({
      headSha: head,
      body: draft?.body ?? "",
      comments: next,
      ...(draft?.verdict ? { verdict: draft.verdict } : {}),
    });
  };
  const commentable = hunkFiles ? commentableLines(hunkFiles) : null;
  const lineComments: PrLineComments | undefined =
    canReview && head && !commit && !stale && review.query.isSuccess && commentable
      ? {
          drafts: comments,
          label: t("Add review comment"),
          canComment: (target) => commentable.has(target),
          onAdd: (target, body) => {
            if (comments.length >= PULL_REQUEST_LIMITS.reviewComments) {
              toast.show({
                tone: "warning",
                message: t("A review can hold up to {p0} comments.", {
                  p0: formatNumber(PULL_REQUEST_LIMITS.reviewComments),
                }),
              });
              return;
            }
            writeComments([...comments, { id: crypto.randomUUID(), ...target, body }]);
          },
          onEdit: (id, body) =>
            writeComments(
              comments.map((comment) => (comment.id === id ? { ...comment, body } : comment)),
            ),
          onRemove: (id) => writeComments(comments.filter((comment) => comment.id !== id)),
          Drafts: PrLineCommentDrafts,
        }
      : undefined;

  const dropped =
    stale && draft && head && hunkFiles ? reapplyDraft(draft, head, hunkFiles).dropped : 0;

  return (
    <div className="flex min-w-0 flex-col gap-3" data-pr-code>
      {stale && draft ? (
        <Alert
          tone="warning"
          title={t("Written before the last push")}
          action={{
            label: t("Re-apply"),
            pending: review.saving,
            disabled: !hunkFiles,
            onClick: () => {
              if (hunkFiles) review.reapply(hunkFiles);
            },
          }}
          secondaryAction={{ label: t("Discard"), onClick: review.discard }}
          data-pr-draft-outdated
        >
          {dropped > 0
            ? t("Review comments: {p0}. Re-apply drops {p1} whose lines changed.", {
                p0: formatNumber(draft.comments.length),
                p1: formatNumber(dropped),
              })
            : t("Review comments: {p0}. Re-apply keeps them on the latest changes.", {
                p0: formatNumber(draft.comments.length),
              })}
        </Alert>
      ) : null}
      {commits.length > 1 || (viewedEnabled && counted.total > 0) ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {commits.length > 1 ? (
            <PrCommitSelect commits={commits} value={commit} onChange={setPicked} />
          ) : null}
          {viewedEnabled && counted.total > 0 ? (
            <Text size="caption" tone="secondary" className="tabular-nums" data-pr-viewed-count>
              {t("{p0} / {p1} viewed", {
                p0: formatNumber(counted.viewed),
                p1: formatNumber(counted.total),
              })}
            </Text>
          ) : null}
        </div>
      ) : null}
      {viewed.error ? (
        <InlineError details={pullRequestErrorMessage(viewed.error, t)}>
          {t("Could not update the viewed files.")}
        </InlineError>
      ) : null}
      {review.error ? (
        <InlineError details={pullRequestErrorMessage(review.error, t)}>
          {t("Could not save the review draft.")}
        </InlineError>
      ) : null}
      {shown.data ? (
        renderDiff({
          diff: shown.data,
          fileAccessory: viewedEnabled
            ? (file) => (
                <ViewedMark
                  state={shownStates.get(file.path) ?? "unviewed"}
                  onChange={(next, range) => toggleViewed(file.path, next, range)}
                />
              )
            : undefined,
          lineComments,
        })
      ) : shown.error ? (
        <InlineError details={pullRequestErrorMessage(shown.error, t)}>
          {t("Could not load the code changes.")}
        </InlineError>
      ) : (
        <SkeletonList
          rows={5}
          lines={1}
          leading="icon"
          trailing="text"
          seed={3}
          label={t("Loading diff…")}
        />
      )}
    </div>
  );
}

/** Shift is held on the click (or Space) that changed the box. */
function withShift(event: ChangeEvent<HTMLInputElement>): boolean {
  return (event.nativeEvent as Partial<MouseEvent>).shiftKey === true;
}

function ViewedMark({
  state,
  onChange,
}: {
  state: ViewedState;
  onChange: (viewed: boolean, range: boolean) => void;
}) {
  const t = useT();
  const changedHint = t("Changed since you marked this file viewed.");
  return (
    <span className="flex shrink-0 items-center gap-1.5" data-pr-viewed={state}>
      {state === "changed" ? (
        <Tooltip label={changedHint}>
          <Badge size="xs" tone="warning">
            {t("Changed")}
          </Badge>
        </Tooltip>
      ) : null}
      <Checkbox
        size="caption"
        label={t("Viewed")}
        checked={state === "viewed"}
        aria-description={state === "changed" ? changedHint : undefined}
        onChange={(event) => onChange(event.currentTarget.checked, withShift(event))}
      />
    </span>
  );
}
