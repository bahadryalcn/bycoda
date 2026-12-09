import { createContext, useContext } from "react";
import { parseGithubWorkItemUrl } from "../../../shared/lib/githubWorkItem";
import { parseWorkItemLink } from "../../../shared/model/workItemLinks";
import { openExternal } from "../../../platform/tauri/openExternal";
import { PrWatchEventRow } from "../../pull-requests/public/transcript";
import type { Block, LinkedWorkItem, SessionMessageAuthor } from "../model/session";
import { ChatIntegrationOpenContext } from "./ChatIntegrationOpenContext";

type HostAuthor = Extract<SessionMessageAuthor, { pullRequests?: unknown }>;
type PrWatchAuthor = HostAuthor & {
  kind: "automation";
  pullRequests: NonNullable<HostAuthor["pullRequests"]>;
};

/** A pull request watch wake that carries its structured events, so it renders as event rows. */
export function isPrWatchAuthor(author: SessionMessageAuthor | undefined): author is PrWatchAuthor {
  return (
    author?.kind === "automation" && author.reason === "pr-watch" && !!author.pullRequests?.length
  );
}

/**
 * Opens a GitHub pull request in the session's pull request panel, the one the sidebar badge and
 * Source Control open. The session pane provides it; `openPanel` passes it where the hook runs in
 * the pane itself.
 */
export const PullRequestPanelContext = createContext<((item: LinkedWorkItem) => void) | null>(null);

/**
 * Opens a pull request in the session's panel; without one (a view outside a session pane) it
 * opens as a document beside the conversation, and without that on GitHub.
 */
export function usePullRequestOpener(
  cwd: string | undefined,
  openPanel?: ((item: LinkedWorkItem) => void) | null,
): (url: string) => void {
  const panelFromPane = useContext(PullRequestPanelContext);
  const panel = openPanel ?? panelFromPane;
  const openItem = useContext(ChatIntegrationOpenContext);
  return (url) => {
    const pullRequest = parseGithubWorkItemUrl(url);
    if (panel && pullRequest?.kind === "pr") return panel(pullRequest);
    const link = parseWorkItemLink(url);
    if (openItem && link) openItem(link, cwd);
    else void openExternal(url).catch(() => {});
  };
}

/** The transcript row of a pull request watch wake; the agent's text stays behind a toggle. */
export function PrWatchMessageRow({
  block,
  cwd,
  embedded = false,
}: {
  block: Block;
  cwd?: string;
  embedded?: boolean;
}) {
  const open = usePullRequestOpener(cwd);
  if (!isPrWatchAuthor(block.author)) return null;
  return (
    <div
      data-outline-anchor={block.id}
      className={`min-w-0 pbs-1 pbe-2 ${embedded ? "-mx-(--ui-space-2)" : "px-4"}`}
    >
      <PrWatchEventRow
        notifications={block.author.pullRequests}
        text={block.text}
        at={block.startedAt ?? undefined}
        onOpen={(notification) => open(notification.url)}
      />
    </div>
  );
}
