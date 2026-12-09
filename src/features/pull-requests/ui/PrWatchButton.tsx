import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { useT } from "../../../shared/i18n";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import { Button } from "../../../shared/ui/Button";
import { Eye } from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { remoteSessionFor } from "../../connections/public/connections";
import { useSessionPullRequests } from "../hooks/useSessionPullRequests";
import { pullRequestErrorMessage } from "../model/prErrors";
import { isSamePullRequest } from "../model/sessionBadge";

type Props = {
  cwd: string | undefined;
  /** The session tab beside which the panel is open; a remote-bound tab reads that session. */
  sessionId: string | undefined;
  pullRequest: PullRequestRef;
  /** Only an open pull request has checks or a merge left to wait for. */
  open: boolean;
};

function WatchButton({ cwd, sessionId: shellId, pullRequest, open }: Props) {
  const t = useT();
  // The tab binding lives in storage; read it once per mount, as the composer's watching line does.
  const [sessionId] = useState(() => (shellId ? (remoteSessionFor(shellId) ?? shellId) : shellId));
  const pullRequests = useSessionPullRequests({ cwd, sessionId });
  const link = pullRequests.links.data?.find((entry) => isSamePullRequest(entry.ref, pullRequest));
  if (!open || !link || link.watch) return null;
  return (
    <>
      <Button
        variant="secondary"
        type="button"
        loading={pullRequests.watchPending}
        tooltip={t("Wake this chat when the checks finish")}
        startIcon={<Eye className="icon-sm" strokeWidth={1.75} />}
        onClick={() => pullRequests.setWatching(link.id, true)}
      >
        {t("Watch")}
      </Button>
      {pullRequests.watchError ? (
        <InlineError details={pullRequestErrorMessage(pullRequests.watchError, t)}>
          {t("Could not watch this pull request.")}
        </InlineError>
      ) : null}
    </>
  );
}

/**
 * Starts the owner's watch on a pull request linked to the session beside it: the Host then
 * wakes that session when the checks finish (its default `until`), and the composer shows
 * "Watching pull request #N" with Stop. Renders nothing for an unlinked, watched or ended pull
 * request, or where no query client is mounted.
 */
export function PrWatchButton(props: Props) {
  // A panel rendered outside the app's query provider (a static preview) has no links to read.
  if (!useContext(QueryClientContext) || !props.sessionId) return null;
  return <WatchButton key={props.sessionId} {...props} />;
}
