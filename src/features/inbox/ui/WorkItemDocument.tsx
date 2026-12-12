import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { t, useLocale } from "../../../shared/i18n";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { InboxDetailSkeleton } from "./InboxLoadingSkeletons";
import { Text } from "../../../shared/ui/Text";
import { CircleX, ExternalLink } from "../../../shared/ui/icons";
import { errorText } from "../../../shared/lib/errors";
import { useTabGroupLogos } from "../../projects/public/useTabGroupLogos";
import type { RecentProject } from "../../projects";
import type { LinkedWorkItem } from "../../sessions";
import { useGithubWorkItem } from "../hooks/useGithubWorkItem";
import { inboxItemKey, inboxProjectsForRail, type InboxItem } from "../model/githubTasks";
import { workItemLabel, type ChatWorkItemTarget } from "../../../shared/model/workItemLinks";
import { resolveChatWorkItem } from "../model/workItemMentionLookup";
import { InboxProviderMark } from "./InboxProviderMark";
import { InboxDetail, type InboxDetailOpenTab } from "./InboxDetail";
import { inboxProjectOptions, type CiRepairProps } from "./InboxPresentation";

export type WorkItemDocumentProps = {
  repairSessions?: CiRepairProps["repairSessions"];
  onRepairChecks?: CiRepairProps["onRepairChecks"];
  onOpenSession?: (sessionId: string) => void | Promise<void>;
  target: LinkedWorkItem | ChatWorkItemTarget;
  cwd: string;
  recents?: RecentProject[];
  visible?: boolean;
  /** The session the panel belongs to; its linked pull request gets a Watch action. */
  sessionId?: string;
  /** A tab to show; a new `request` shows it again after the owner moved on. */
  openTab?: InboxDetailOpenTab;
};

const NO_PROJECTS: RecentProject[] = [];

export function WorkItemDocument({
  repairSessions,
  onRepairChecks,
  onOpenSession,
  target,
  cwd,
  recents = NO_PROJECTS,
  visible = true,
  sessionId,
  openTab,
}: WorkItemDocumentProps) {
  useLocale();
  const logos = useTabGroupLogos();
  const projects = useMemo(() => inboxProjectsForRail(recents, cwd), [cwd, recents]);
  const projectOptions = useMemo(() => inboxProjectOptions(projects, logos), [logos, projects]);
  const linkedTarget = "source" in target ? null : target;
  const chatTarget = "source" in target ? target : null;
  const linked = useGithubWorkItem(linkedTarget, cwd);
  const queryClient = useQueryClient();
  const chatKey = ["inbox", "chatWorkItem", cwd, chatTarget] as const;
  const chat = useQuery({
    queryKey: chatKey,
    queryFn: async ({ signal }) => {
      const item = await resolveChatWorkItem(chatTarget!, cwd, signal);
      if (!item) throw new Error(t("This work item was not found in your connected trackers."));
      return item;
    },
    enabled: chatTarget !== null && visible,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const item = chatTarget ? chat.data : linked.item;
  const loading = chatTarget ? chat.isPending || (!!chat.error && chat.isFetching) : linked.loading;
  const error = chatTarget ? chat.error && errorText(chat.error) : linked.error;
  const setItem = (next: InboxItem) => {
    if (chatTarget) queryClient.setQueryData(chatKey, next);
    else linked.setItem(next);
  };
  const externalUrl = "url" in target ? target.url : undefined;
  const [errorForUrl, setErrorForUrl] = useState<string | null>(null);
  if (errorForUrl && errorForUrl !== externalUrl) setErrorForUrl(null);
  const openProblem = errorForUrl === externalUrl ? t("Could not open the link. Try again.") : "";
  const targetUrlRef = useRef(externalUrl);
  targetUrlRef.current = externalUrl;
  return (
    <div
      aria-busy={loading}
      data-chat-work-item-document={chatTarget?.provider}
      className="@container/linked flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      {item ? (
        <InboxDetail
          key={inboxItemKey(item)}
          item={item}
          cwd={cwd}
          projects={projectOptions}
          revision={0}
          relatedSessions={[]}
          mode={chatTarget ? "document" : "panel"}
          visible={visible}
          repairSessions={repairSessions}
          onRepairChecks={onRepairChecks}
          onOpenSession={onOpenSession}
          onItemChange={setItem}
          externalUrl={chatTarget ? externalUrl : undefined}
          sessionId={sessionId}
          openTab={openTab}
        />
      ) : chatTarget && loading ? (
        <div className="p-4">
          <InboxDetailSkeleton label={t("Looking up work item…")} />
        </div>
      ) : error ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-(--space-10) text-center">
          {chatTarget ? (
            <Text size="secondary" tone="secondary" className="flex items-center gap-2">
              <InboxProviderMark provider={chatTarget.provider} className="icon-sm shrink-0" />
              {workItemLabel(chatTarget)}
            </Text>
          ) : null}
          <CircleX tone="danger" className="icon-lg" strokeWidth={1.5} />
          <ErrorNotice className="max-w-sm" title={t("Could not load this item.")} detail={error} />
          {openProblem ? <InlineError>{openProblem}</InlineError> : null}
          <div className="flex flex-wrap justify-center gap-2">
            {chatTarget ? (
              <Button variant="secondary" type="button" onClick={() => void chat.refetch()}>
                {t("Retry")}
              </Button>
            ) : null}
            {externalUrl ? (
              <Button
                variant="secondary"
                type="button"
                onClick={() => {
                  setErrorForUrl(null);
                  openUrlSafely(externalUrl, () => {
                    if (targetUrlRef.current === externalUrl) setErrorForUrl(externalUrl);
                  });
                }}
              >
                <ExternalLink className="icon-sm" strokeWidth={1.5} />
                {chatTarget ? t("Open in browser") : t("Open on GitHub")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="p-4">
          <InboxDetailSkeleton />
        </div>
      )}
    </div>
  );
}
