import { useState } from "react";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import {
  Check,
  ChevronRight,
  CircleAlert,
  GitPullRequest,
  Maximize2,
  Minus,
  X,
} from "../../../shared/ui/icons";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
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
  const openPr = () => openUrlSafely(pr.url);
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
              loading={view.loading}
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
              <Maximize2 className="icon-sm" strokeWidth={1.75} />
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
            <span className="flex w-3.5 shrink-0 justify-center">
              <GitPullRequest className="icon-xs" tone="secondary" strokeWidth={1.75} />
            </span>
            <Text as="span" size="inherit" tone="neutral" truncate>
              {pr.title}
            </Text>
          </Button>
          {view.error && !view.checks ? (
            <GitFeedback
              title={t("Checks failed to load")}
              detail={view.error}
              onRetry={view.refresh}
            />
          ) : null}
          {listed.map((check) => (
            <CheckRow key={`${check.workflow}:${check.name}`} check={check} />
          ))}
          {counts.pass ? (
            <Button
              variant="item"
              type="button"
              onClick={onFocus ?? openPr}
              className="mx-1 min-w-0 justify-start gap-2"
            >
              <span className="flex w-3.5 shrink-0 justify-center">
                <Check className="icon-xs" tone="success" strokeWidth={2} />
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
  loading,
  failed,
  running,
  passed,
  total,
}: {
  loading: boolean;
  failed: number;
  running: number;
  passed: number;
  total: number;
}) {
  if (loading) return <WorkingIndicator size="xs" label={t("Loading checks")} />;
  if (!total) return null;
  const mark = failed ? (
    <X className="icon-xs shrink-0" tone="danger" strokeWidth={2} />
  ) : running ? (
    <WorkingIndicator size="xs" />
  ) : (
    <Check className="icon-xs shrink-0" tone="success" strokeWidth={2} />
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

function CheckRow({ check }: { check: GithubPrCheck }) {
  const duration = checkDuration(check.startedAt, check.completedAt);
  const mark =
    check.state === "fail" ? (
      <X className="icon-xs shrink-0" tone="danger" strokeWidth={2} />
    ) : check.state === "pending" ? (
      <WorkingIndicator size="xs" />
    ) : check.state === "cancel" ? (
      <Minus className="icon-xs shrink-0" tone="muted" strokeWidth={2} />
    ) : (
      <CircleAlert className="icon-xs shrink-0" tone="warning" strokeWidth={1.75} />
    );
  return (
    <Button
      variant="item"
      type="button"
      disabled={!check.url}
      disabledReason={t("No link available")}
      onClick={() => check.url && openUrlSafely(check.url)}
      className="mx-1 min-w-0 justify-start gap-2"
      data-git-pr-check={check.state}
    >
      <span className="flex w-3.5 shrink-0 justify-center">{mark}</span>
      <Text as="span" size="inherit" tone="neutral" truncate className="min-w-0 flex-1">
        {check.name}
      </Text>
      {duration ? (
        <Text as="span" size="caption" tone="muted" className="shrink-0 tabular-nums">
          {duration}
        </Text>
      ) : null}
      {check.url ? (
        <ChevronRight className="icon-xs shrink-0" tone="secondary" strokeWidth={1.75} />
      ) : null}
    </Button>
  );
}
