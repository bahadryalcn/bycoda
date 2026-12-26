import { useContext, useRef, useState } from "react";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { ActionHost } from "../../../shared/ui/ActionHost";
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
  MessageSquare,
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
import { CheckRepairForm } from "../../inbox/public/checkRepair";
import { saveGitPanelSectionOpen, useGitPanelSectionsOpen } from "../model/panelSections";
import { PullRequestSessionsContext, type PullRequestSession } from "./PullRequestSessionsContext";
import { GitFeedback } from "./GitFeedback";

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
 * The open pull request of the checked-out branch: its title, the checks that did not pass, one
 * per row, and the sessions linked to it. Passed checks are only counted in the heading.
 */
export function GitPullRequestSection({
  cwd,
  pr,
  onFocus,
}: {
  cwd: string;
  pr: GitPr;
  /**
   * Opens the pull request in the app's panel, as the graph opens its full view. Without it the
   * expand button and title open the pull request in the browser.
   */
  onFocus?: () => void;
}) {
  useLocale();
  const isOpen = useGitPanelSectionsOpen().pullRequest;
  const shell = useContext(PullRequestSessionsContext);
  const [fixing, setFixing] = useState<GithubPrCheck | null>(null);
  const fixAnchor = useRef<HTMLButtonElement | null>(null);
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
  const ref = repo ? { repo, number: pr.number } : null;
  const sessions = ref && shell ? shell.linked(ref) : [];
  const headOid = view.checks?.headOid;
  const repair = ref && headOid ? shell?.repair : undefined;
  return (
    <div
      {...surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0")}
      data-section="pullRequest"
      data-git-pull-request=""
    >
      <SectionLabel
        className="px-1.5"
        collapsible
        expanded={isOpen}
        onExpandedChange={(next) => saveGitPanelSectionOpen("pullRequest", next)}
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
        <div className="flex max-h-52 min-h-0 flex-col overflow-y-auto pb-1">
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
            <CheckRow
              key={`${check.workflow}:${check.name}`}
              cwd={cwd}
              check={check}
              fixing={fixing === check}
              onFix={
                repair && check.state === "fail"
                  ? (anchor) => {
                      fixAnchor.current = anchor;
                      setFixing(check);
                    }
                  : undefined
              }
            />
          ))}
          {sessions.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              onOpen={() => shell?.onOpen(session.id)}
            />
          ))}
        </div>
      ) : null}
      {fixing && repair && ref && headOid ? (
        <CheckRepairForm
          anchor={fixAnchor}
          checks={[fixing]}
          headOid={headOid}
          cwd={cwd}
          repo={ref.repo}
          repair={{
            number: pr.number,
            url: pr.url,
            sessions: repair.sessions,
            onStart: (request, sessionId) =>
              repair.onStart({ ...ref, title: pr.title, url: pr.url }, request, sessionId),
          }}
          onClose={() => setFixing(null)}
        />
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

const SESSION_STATUS: Record<PullRequestSession["status"], () => string> = {
  approval: () => t("Needs approval"),
  working: () => t("Working"),
  waiting: () => t("Waiting"),
  done: () => t("Done"),
};

function SessionRow({ session, onOpen }: { session: PullRequestSession; onOpen: () => void }) {
  return (
    <Button
      variant="item"
      type="button"
      onClick={onOpen}
      className="mx-1 min-w-0 justify-start gap-2"
      data-git-pr-session={session.id}
    >
      <span className="flex w-4 shrink-0 justify-center">
        <MessageSquare className="icon-sm" tone="secondary" strokeWidth={1.5} />
      </span>
      <Text as="span" size="inherit" tone="neutral" truncate className="min-w-0 flex-1">
        {session.title}
      </Text>
      <Text
        as="span"
        size="caption"
        tone={session.status === "approval" ? "warning" : "muted"}
        className="shrink-0"
      >
        {SESSION_STATUS[session.status]()}
      </Text>
    </Button>
  );
}

function CheckRow({
  cwd,
  check,
  fixing,
  onFix,
}: {
  cwd: string;
  check: GithubPrCheck;
  fixing: boolean;
  onFix?: (anchor: HTMLButtonElement) => void;
}) {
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
  const row = (
    <Button
      variant="item"
      type="button"
      disabled={!check.url}
      disabledReason={t("No link available")}
      onClick={() => check.url && openPullRequestLink(cwd, check.url)}
      className={`min-w-0 justify-start gap-2 ${onFix ? "flex-1" : "mx-1"}`}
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
      {check.url && !onFix ? (
        <ChevronRight className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />
      ) : null}
    </Button>
  );
  if (!onFix) return row;
  return (
    <ActionHost className="mx-1" padding={{ end: "xs" }} interactionOpen={fixing}>
      {row}
      <Button
        variant="secondary"
        size="xs"
        motion="none"
        type="button"
        aria-expanded={fixing}
        aria-haspopup="dialog"
        className="shrink-0"
        onClick={(event) => onFix(event.currentTarget)}
      >
        {t("Fix with AI")}
      </Button>
    </ActionHost>
  );
}
