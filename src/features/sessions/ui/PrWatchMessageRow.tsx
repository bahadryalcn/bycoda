import { useContext } from "react";
import { parseWorkItemLink } from "../../../shared/model/workItemLinks";
import { openExternal } from "../../../platform/tauri/openExternal";
import { PrWatchEventRow } from "../../pull-requests/public/transcript";
import type { Block, SessionMessageAuthor } from "../model/session";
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
 * Opens a pull request beside the conversation, like a linked work item; without a panel host
 * (a detached view) it opens on GitHub.
 */
export function usePullRequestOpener(cwd: string | undefined): (url: string) => void {
  const openItem = useContext(ChatIntegrationOpenContext);
  return (url) => {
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
