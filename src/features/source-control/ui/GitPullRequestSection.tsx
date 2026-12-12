import { useState } from "react";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import {
  Check,
  ChevronRight,
  CircleAlert,
  Clock,
  GitPullRequest,
  Maximize2,
  Minus,
  X,
} from "../../../shared/ui/icons";
import { openPullRequestLink } from "./PullRequestOpenContext";
import { t, useLocale } from "../../../shared/i18n/git";
import type { GitPr } from "../../../platform/tauri/fs";
import {
  checkDuration,
  countChecks,
  useGithubPrChecks,
  type GithubPrCheck,
} from "../../inbox/public/prChecks";
import { GitFeedback } from "./GitFeedback";

// Session-wide disclosure memory, like the graph's.
let pullRequestOpen = true;

/** `owner/name` of a github.com pull request URL. */
export function githubRepoOfPrUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== "https://github.com") return null;
    const [owner, name, kind] = parsed.pathname.split("/").filter(Boolean);
    return owner && name && kind === "pull" ? `${owner}/${name}` : null;
  } catch {
    return null;
  }
}

/**
 * The open pull request of the checked-out branch and its checks, above the graph.
 * Failing and running checks are listed one per row; passed ones fold into one row.
 */
export function GitPullRequestSection({
  cwd,
  pr,
  onFocus,
  popover = false,
}: {
  cwd: string;
  pr: GitPr;
  /**
   * Opens the pull request in the app's panel, as the graph opens its full view. Without it the
   * expand button, title and passed-checks rows open the pull request in the browser.
   */
  onFocus?: () => void;
  /** True when rendered inside the bottom dock's upward Popover (no outer top border, always open). */
  popover?: boolean;
}) {
  useLocale();
  const [open, setOpen] = useState(pullRequestOpen);
  const isOpen = popover || open;
  const repo = githubRepoOfPrUrl(pr.url);
  const view = useGithubPrChecks({
    provider: "github",
    cwd,
    repo: repo ?? "",
    number: pr.number,
    enabled: !!repo,
    open: true,
  });
  const checks = view.checks?.checks ?? [];
  const counts = countChecks(checks);
  const counted = checks.length - counts.skipping;
  const listed = checks.filter((check) => check.state !== "pass" && check.state !== "skipping");
  const openPr = () => openPullRequestLink(cwd, pr.url);
  return (
    <div
      {...(popover
        ? { className: "flex min-h-0 flex-col" }
        : surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0"))}
      data-git-pull-request=""
    >
      <SectionLabel
        className="px-1.5"
        collapsible={!popover}
        expanded={isOpen}
        onExpandedChange={
          popover
            ? undefined
            : () => {
                pullRequestOpen = !open;
                setOpen(pullRequestOpen);
              }
        }
        actions={
          <>
            <PrStatus
              failed={counts.fail}
              running={counts.pending + counts.approval}
              passed={counts.pass}
              total={counted}
            />
            <Button
              size="sm"
              iconOnly
              label={t("Open pull request")}
              variant="ghost"
              motion="none"
              type="button"
              onClick={onFocus ?? openPr}
            >
              <Maximize2 className="icon-sm" strokeWidth={1.5} />
            </Button>
          </>
        }
      >
        {`${t("Pull request")} #${pr.number}`}
      </SectionLabel>
      {isOpen ? (
        <div className="flex max-h-64 min-h-0 flex-col overflow-y-auto pb-1">
          <Button
            variant="item"
            type="button"
            onClick={onFocus ?? openPr}
            className="mx-1 min-w-0 justify-start gap-2"
          >
            <span className="flex w-4 shrink-0 justify-center">
              <GitPullRequest className="icon-sm" tone="secondary" strokeWidth={1.5} />
            </span>
            <Text as="span" size="inherit" tone="neutral" truncate>
              {pr.title}
            </Text>
          </Button>
          {view.loading && !view.checks && !view.error ? (
            <SkeletonList
              rows={2}
              lines={1}
              leading="icon"
              trailing="text"
              density="compact"
              seed={4}
              className="px-1"
              label={t("Loading checks")}
            />
          ) : null}
          {view.error && !view.checks ? (
            <GitFeedback
              title={t("Checks failed to load")}
              detail={view.error}
              onRetry={view.refresh}
            />
          ) : null}
          {listed.map((check) => (
            <CheckRow key={`${check.workflow}:${check.name}`} cwd={cwd} check={check} />
          ))}
          {counts.pass ? (
            <Button
              variant="item"
              type="button"
              onClick={onFocus ?? openPr}
              className="mx-1 min-w-0 justify-start gap-2"
            >
              <span className="flex w-4 shrink-0 justify-center">
                <Check className="icon-sm" tone="success" strokeWidth={1.5} />
              </span>
              <Text as="span" size="inherit" tone="secondary" truncate>
                {t("{p0} checks passed", { p0: counts.pass })}
              </Text>
            </Button>
          ) : null}
          {!view.loading && !view.error && counted === 0 ? (
            <Text size="caption" tone="muted" className="px-3 py-1">
              {t("No checks reported")}
            </Text>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PrStatus({
  failed,
  running,
  passed,
  total,
}: {
  failed: number;
  running: number;
  passed: number;
  total: number;
}) {
  if (!total) return null;
  const mark = failed ? (
    <X className="icon-xs shrink-0" tone="danger" strokeWidth={1.5} />
  ) : running ? (
    <Clock className="icon-xs shrink-0" tone="secondary" strokeWidth={1.5} />
  ) : (
    <Check className="icon-xs shrink-0" tone="success" strokeWidth={1.5} />
  );
  return (
    <span className="me-1 flex shrink-0 items-center gap-1" data-git-pr-status="">
      {mark}
      <Text
        as="span"
        size="caption"
        tone={failed ? "danger" : "secondary"}
        className="tabular-nums"
      >
        {failed ? t("{p0} failed checks", { p0: failed }) : `${passed}/${total}`}
      </Text>
    </span>
  );
}

function CheckRow({ cwd, check }: { cwd: string; check: GithubPrCheck }) {
  const duration = checkDuration(check.startedAt, check.completedAt);
  const mark =
    check.state === "fail" ? (
      <X className="icon-sm shrink-0" tone="danger" strokeWidth={1.5} />
    ) : check.state === "pending" ? (
      <Clock className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />
    ) : check.state === "cancel" ? (
      <Minus className="icon-sm shrink-0" tone="muted" strokeWidth={1.5} />
    ) : (
      <CircleAlert className="icon-sm shrink-0" tone="warning" strokeWidth={1.5} />
    );
  return (
    <Button
      variant="item"
      type="button"
      disabled={!check.url}
      disabledReason={t("No link available")}
      onClick={() => check.url && openPullRequestLink(cwd, check.url)}
      className="mx-1 min-w-0 justify-start gap-2"
      data-git-pr-check={check.state}
    >
      <span className="flex w-4 shrink-0 justify-center">{mark}</span>
      <Text as="span" size="inherit" tone="neutral" truncate className="min-w-0 flex-1">
        {check.name}
      </Text>
      {duration ? (
        <Text as="span" size="caption" tone="muted" className="shrink-0 tabular-nums">
          {duration}
        </Text>
      ) : null}
      {check.url ? (
        <ChevronRight className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />
      ) : null}
    </Button>
  );
}
