import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useState, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { remoteSessionFor } from "../../connections/public/connections";
import type { SessionPullRequestLink } from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { Eye, EyeOff, GitPullRequest } from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { NoticeButton } from "../../../shared/ui/Notice";
import { NoticeCard } from "../../../shared/ui/NoticeCard";
import { useSessionPullRequests } from "../hooks/useSessionPullRequests";
import { pullRequestErrorMessage } from "../model/prErrors";
import { linkHolds } from "../model/watchHolding";

type Props = {
  cwd: string | undefined;
  /** The session tab; a tab bound to a remote Host session reads that session's links. */
  sessionId: string | undefined;
  /** Opens a watched pull request beside the conversation. */
  onOpen: (url: string) => void;
};

const linkName = (link: SessionPullRequestLink) => `#${link.ref.number} · ${link.ref.repo}`;

function MenuAction({
  label,
  menuLabel,
  links,
  itemIcon,
  quiet,
  all,
  onPick,
}: {
  label: string;
  menuLabel: string;
  links: readonly SessionPullRequestLink[];
  itemIcon: ReactNode;
  quiet?: boolean;
  /** Adds a last row that picks every link. */
  all?: string;
  onPick: (links: readonly SessionPullRequestLink[]) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button
        variant={quiet ? "ghost" : "secondary"}
        size="sm"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        {label}
      </Button>
      {anchor ? (
        <DropdownMenu
          anchor={anchor}
          label={menuLabel}
          size="sm"
          onClose={() => setAnchor(null)}
          onPick={(id) => {
            setAnchor(null);
            onPick(id === "*" ? links : links.filter((link) => link.id === id));
          }}
          items={[
            ...links.map((link) => ({
              kind: "item" as const,
              id: link.id,
              label: linkName(link),
              icon: itemIcon,
            })),
            ...(all ? [{ kind: "item" as const, id: "*", label: all, icon: itemIcon }] : []),
          ]}
        />
      ) : null}
    </>
  );
}

function WatchingNotice({ cwd, sessionId: shellId, onOpen }: Props) {
  const t = useT();
  // The tab binding lives in storage; read it once per mount (the caller keys this by session).
  // shortcut: a binding made while the notice is mounted is seen on the next mount; subscribe to
  // tab bindings if a session can gain a remote binding while its pane stays open.
  const [sessionId] = useState(() => (shellId ? (remoteSessionFor(shellId) ?? shellId) : shellId));
  const pullRequests = useSessionPullRequests({ cwd, sessionId });
  const holding = (pullRequests.links.data ?? []).filter(linkHolds);
  const [first] = holding;
  if (!first) return null;
  const stop = (links: readonly SessionPullRequestLink[]) => {
    for (const link of links) pullRequests.setWatching(link.id, false);
  };
  // What the wait ends on: checks finishing, or the merge (updates wake the agent sooner).
  const untilMerged = holding.filter((link) => link.watch?.until === "merged").length;
  const detail =
    untilMerged === 0
      ? holding.length === 1
        ? t("Waits for the checks to finish, then the agent continues.")
        : t("Waits for their checks to finish, then the agent continues.")
      : untilMerged === holding.length
        ? holding.length === 1
          ? t("Waits for the merge. Check results, reviews and comments wake the agent sooner.")
          : t("Waits for the merges. Check results, reviews and comments wake the agent sooner.")
        : t(
            "Waits for checks and merges. Check results, reviews and comments wake the agent sooner.",
          );
  return (
    <NoticeCard
      kind="neutral"
      // The composer's other notices float the same way, so chat artwork never shows through.
      elevated
      icon={<Eye aria-hidden />}
      live="polite"
      data-pr-watching={holding.length}
      title={
        holding.length === 1
          ? t("Waiting · Watching pull request #{p0}", { p0: first.ref.number })
          : t("Waiting · Watching {p0} pull requests", { p0: holding.length })
      }
      detail={detail}
      actions={
        holding.length === 1 ? (
          <>
            <NoticeButton action={{ label: t("Details"), onClick: () => onOpen(first.url) }} />
            <NoticeButton quiet action={{ label: t("Stop"), onClick: () => stop([first]) }} />
          </>
        ) : (
          <>
            <MenuAction
              label={t("Details")}
              menuLabel={t("Pull requests")}
              links={holding}
              itemIcon={<GitPullRequest className="icon-sm" strokeWidth={1.5} />}
              onPick={([link]) => link && onOpen(link.url)}
            />
            <MenuAction
              quiet
              label={t("Stop")}
              menuLabel={t("Stop")}
              links={holding}
              itemIcon={<EyeOff className="icon-sm" strokeWidth={1.5} />}
              all={t("Stop all")}
              onPick={stop}
            />
          </>
        )
      }
    >
      {pullRequests.watchError ? (
        <InlineError className="mt-1">
          {pullRequestErrorMessage(pullRequests.watchError, t)}
        </InlineError>
      ) : null}
    </NoticeCard>
  );
}

/**
 * The composer line while the agent waits on watched pull requests:
 * `Waiting · Watching pull request #N` with Details (opens it) and Stop (ends the watch, no
 * confirmation), and a line saying what the wait ends on (checks or the merge) and what wakes the
 * agent. Several watches name their count; Details and Stop then pick from a menu.
 * Renders nothing when no watch holds the session or no query client is mounted.
 */
export function PrWatchingNotice(props: Props) {
  // A pane rendered outside the app's query provider (a static preview) has no links to read.
  if (!useContext(QueryClientContext)) return null;
  return <WatchingNotice {...props} />;
}
