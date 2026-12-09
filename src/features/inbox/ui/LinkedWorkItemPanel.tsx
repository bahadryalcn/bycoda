import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { t, useLocale } from "../../../shared/i18n";
import { useDragResize } from "../../../shared/hooks/useDragResize";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Sash } from "../../../shared/ui/Sash";
import { Spinner } from "../../../shared/ui/Spinner";
import { Text } from "../../../shared/ui/Text";
import { hasActiveOverlay } from "../../../shared/ui/overlay";
import { CircleX, ExternalLink, X } from "../../../shared/ui/icons";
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

const LINKED_PANEL_MIN_WIDTH = 360;
const LINKED_PANEL_DEFAULT_WIDTH = 520;
let rememberedLinkedPanelWidth = LINKED_PANEL_DEFAULT_WIDTH;

type WorkItemDocumentProps = {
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
        <Text
          as="div"
          size="inherit"
          tone="secondary"
          className="flex h-full items-center justify-center gap-2"
        >
          <Spinner size="md" />
          {t("Looking up work item…")}
        </Text>
      ) : error ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-(--space-10) text-center">
          {chatTarget ? (
            <Text size="secondary" tone="secondary" className="flex items-center gap-2">
              <InboxProviderMark provider={chatTarget.provider} className="icon-sm shrink-0" />
              {workItemLabel(chatTarget)}
            </Text>
          ) : null}
          <CircleX tone="danger" className="icon-lg" strokeWidth={1.75} />
          <Alert
            tone="danger"
            className="max-w-sm"
            title={t("Could not load this item.")}
            extra={<ErrorDetails title={t("Could not load this item.")} detail={error} />}
          />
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
                <ExternalLink className="icon-sm" strokeWidth={1.75} />
                {chatTarget ? t("Open in browser") : t("Open on GitHub")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <Text
          as="div"
          size="inherit"
          tone="secondary"
          className="flex h-full items-center justify-center"
        >
          <Spinner size="md" />
        </Text>
      )}
    </div>
  );
}

export function LinkedWorkItemPanel({
  target,
  visible = true,
  onClose,
  ...props
}: Omit<WorkItemDocumentProps, "target"> & { target: LinkedWorkItem; onClose: () => void }) {
  useLocale();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const kindLabel = target.kind === "pr" ? t("pull request") : t("issue");
  const resize = useDragResize({
    min: LINKED_PANEL_MIN_WIDTH,
    max: () =>
      Math.max(
        LINKED_PANEL_MIN_WIDTH,
        Math.round(
          (typeof window === "undefined" ? LINKED_PANEL_DEFAULT_WIDTH / 0.65 : window.innerWidth) *
            0.65,
        ),
      ),
    defaultWidth: LINKED_PANEL_DEFAULT_WIDTH,
    initial: rememberedLinkedPanelWidth,
    direction: "left",
    onCommit: (width) => {
      rememberedLinkedPanelWidth = width;
    },
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the window Escape listener with panel visibility.
  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || hasActiveOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [visible]);

  return (
    <Text
      as="aside"
      size="inherit"
      tone="neutral"
      ref={resize.setPaneRef}
      aria-label={t("Linked {p0} #{p1}", { p0: kindLabel, p1: target.number })}
      aria-hidden={!visible}
      inert={!visible || undefined}
      data-linked-work-item-panel
      {...surfaceAttributes(
        { variant: "opaque-canvas", frame: "pane", edge: "left" },
        `relative min-h-0 max-w-full shrink-0 flex-col @max-[950px]/main-row:absolute @max-[950px]/main-row:inset-y-0 @max-[950px]/main-row:right-0 @max-[950px]/main-row:z-(--layer-pane-sheet) @max-[950px]/main-row:shadow-(--ui-elevation-floating) ${visible ? "flex linked-work-item-enter" : "hidden"}`,
      )}
    >
      <Sash
        {...resize.sashProps}
        appearance="hidden"
        label={t("Resize linked {p0} panel", { p0: kindLabel })}
        className="absolute inset-y-0 start-0"
      />
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Close {p0} panel", { p0: kindLabel })}
        onClick={onClose}
        className="absolute end-2 top-1 z-1"
      >
        <X className="icon-sm" strokeWidth={1.75} />
      </Button>
      <WorkItemDocument {...props} target={target} visible={visible} />
    </Text>
  );
}
