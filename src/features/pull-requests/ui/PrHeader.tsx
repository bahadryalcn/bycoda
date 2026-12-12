import type { ReactNode } from "react";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { useFormat, useT } from "../../../shared/i18n";
import type {
  PullRequestDetail,
  PullRequestRef,
} from "../../../shared/model/host-contracts/pull-requests";
import { copyText } from "../../../platform/tauri/clipboard";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { DiffStat } from "../../../shared/ui/DiffStat";
import { Heading } from "../../../shared/ui/Heading";
import { ExternalLink, GitCompare, Terminal } from "../../../shared/ui/icons";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { Text } from "../../../shared/ui/Text";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { playCue } from "../../settings/public/sounds";
import { prLiveStatus } from "./PrLiveStatus";

type Props = {
  pullRequest: PullRequestRef;
  url: string;
  /** Shown until the detail arrives, so the header never waits for the read. */
  title: string;
  detail?: PullRequestDetail;
  /** The primary control at the end of the first row (`PrMergeControl`). */
  merge?: ReactNode;
  /** Further owner actions before the primary control (Ask). */
  actions?: ReactNode;
  /** Owner content under the header lines (related sessions, a start error). */
  children?: ReactNode;
  /** Leaves room at the top end for the owning panel's close button. */
  reserveEnd?: boolean;
};

/**
 * The pull request panel's header: `owner/repo #N` with its GitHub link and state, the title,
 * author and last update, `base ← head` with a copyable `gh pr checkout N`, the size of the
 * change, and the merge control on the first row.
 */
export function PrHeader({
  pullRequest,
  url,
  title,
  detail,
  merge,
  actions,
  children,
  reserveEnd = false,
}: Props) {
  const t = useT();
  const { formatNumber } = useFormat();
  const state = detail ? prLiveStatus(detail, t, formatNumber).state : null;
  const updatedAt = detail ? Date.parse(detail.updatedAt) : Number.NaN;
  const checkout = `gh pr checkout ${pullRequest.number}`;
  return (
    <header className="flex min-w-0 flex-col gap-1.5" data-pr-header>
      <div
        className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 ${reserveEnd ? "pe-8" : ""}`}
      >
        <Text
          as="div"
          size="caption"
          tone="secondary"
          className="flex min-w-0 items-center gap-1"
          data-pr-header-ref
        >
          <Text size="inherit" tone="inherit" truncate className="min-w-0">
            {pullRequest.repo}
          </Text>
          <span className="shrink-0 tabular-nums">#{pullRequest.number}</span>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            type="button"
            label={t("Open on GitHub")}
            disabled={!url}
            disabledReason={t("No link available")}
            onClick={() => openUrlSafely(url)}
          >
            <ExternalLink className="icon-sm" strokeWidth={1.5} />
          </Button>
        </Text>
        {state ? (
          <Badge size="xs" tone={state.tone} className="shrink-0">
            {state.label}
          </Badge>
        ) : null}
        {actions || merge ? (
          <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {actions}
            {merge}
          </div>
        ) : null}
      </div>
      <Heading size="section" level={2} lines={3} className="break-words">
        {title}
      </Heading>
      {!detail ? (
        // Holds the author, branch and size lines until the read arrives, so the tabs below never move.
        <Skeleton
          aria-hidden
          placeholder={
            <div className="flex min-w-0 flex-col gap-2 py-1" aria-hidden data-pr-header-pending>
              <SkeletonBar width="min(45%, 12rem)" />
              <SkeletonBar width="min(72%, 20rem)" />
            </div>
          }
        />
      ) : null}
      {detail ? (
        <Text
          as="div"
          size="caption"
          tone="secondary"
          className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1"
          data-pr-header-meta
        >
          {detail.author ? (
            <Text size="inherit" tone="neutral" weight="medium" truncate className="min-w-0">
              {detail.author.login}
            </Text>
          ) : null}
          {Number.isFinite(updatedAt) ? (
            <>
              {detail.author ? <span aria-hidden>·</span> : null}
              <Timestamp value={updatedAt} format="relative" prefix={t("Updated")} />
            </>
          ) : null}
        </Text>
      ) : null}
      {detail ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {detail.baseBranch && detail.headBranch ? (
            <Text
              as="div"
              size="caption"
              tone="secondary"
              className="flex min-w-0 items-center gap-1"
              data-pr-header-branches
            >
              <GitCompare className="icon-xs shrink-0" strokeWidth={1.5} aria-hidden />
              <span className="min-w-0 font-mono wrap-anywhere">
                {detail.baseBranch} ← {detail.headBranch}
              </span>
              <CopyButton
                iconOnly
                type="button"
                className="shrink-0"
                icon={<Terminal className="icon-sm" strokeWidth={1.5} />}
                label={t("Copy command")}
                tooltip={checkout}
                resetKeys={[checkout]}
                onCopy={async () => {
                  await copyText(checkout);
                  playCue("copy");
                }}
              />
            </Text>
          ) : null}
          <Text
            as="div"
            size="caption"
            tone="secondary"
            className="ms-auto flex shrink-0 items-center gap-1.5 tabular-nums"
            data-pr-header-size
          >
            <span>
              {detail.changedFiles === 1
                ? t("{p0} file", { p0: formatNumber(detail.changedFiles) })
                : t("{p0} files", { p0: formatNumber(detail.changedFiles) })}
            </span>
            <DiffStat additions={detail.additions} deletions={detail.deletions} showZero />
          </Text>
        </div>
      ) : null}
      {children}
    </header>
  );
}
