import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useQueryVisible } from "../../../shared/hooks/useQueryVisible";
import { useT, useFormat } from "../../../shared/i18n";
import {
  controlSessionWork,
  sessionWorkRefresh,
  sessionWorkActions,
  SessionWorkResultSchema,
  type SessionWorkItem,
  type SessionWorkAction,
} from "../../../shared/model/host-contracts/session-work";
import { Button } from "../../../shared/ui/Button";
import {
  CheckList,
  ChevronRight,
  Clock,
  GitBranch,
  Pause,
  Play,
  Square,
  RefreshCw,
} from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { StatusText, type StatusTextTone } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { openWorkBoardAt } from "../../tasks/public/workBoard";
import { invalidateHostAutomationReads } from "../../automations/public/hostMachines";
import {
  automationProposalSnapshot,
  subscribeAutomationProposal,
} from "../../automations/public/proposal";
import { remoteRequest } from "../model/connections";
import { presentRemoteError } from "../model/remoteFailure";
import "./SessionWorkStrip.css";

type Target = { machineId: string; environmentId: string; projectId: string; sessionId: string };

function openItem(item: SessionWorkItem, { machineId, environmentId, projectId }: Target) {
  if (item.kind === "automation")
    openWorkBoardAt({
      automation: { machineId, environmentId, projectId, id: item.id, resetFilters: true },
    });
  else if (item.kind === "goal") openWorkBoardAt({ epic: { machineId, epicId: item.id } });
  else openWorkBoardAt({ task: { machineId, taskId: item.id } });
}

/** Only the visible chat mounts this panel. An empty session takes no space. */
export function SessionWorkStrip({
  target,
  busy,
  createdTask,
  onTaskVisible,
}: {
  target: Target;
  busy: boolean;
  createdTask?: { machineId: string; taskId: string };
  onTaskVisible?: () => void;
}) {
  const { machineId, environmentId, projectId, sessionId } = target;
  const visible = useQueryVisible();
  const t = useT();
  const { formatNumber, formatDate } = useFormat();
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const writing = useRef(false);
  const { data, refetch, error, isFetching } = useQuery({
    queryKey: ["work.forSession", machineId, environmentId, projectId, sessionId],
    queryFn: async () =>
      SessionWorkResultSchema.parse(
        await remoteRequest(
          machineId,
          "work.forSession",
          { projectId, sessionId },
          false,
          false,
          environmentId,
        ),
      ),
    enabled: visible,
    retry: 1,
    gcTime: 0,
    refetchInterval: (q) => (q.state.error ? false : sessionWorkRefresh(q.state.data, busy)),
  });
  const createdId = createdTask?.machineId === machineId ? createdTask.taskId : undefined;
  const last = useRef({ busy, createdId });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync Host work after a turn ends or a slash command creates work without a turn.
  useEffect(() => {
    const previous = last.current;
    last.current = { busy, createdId };
    if ((previous.busy && !busy) || (createdId && createdId !== previous.createdId)) void refetch();
  }, [busy, createdId, refetch]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Retire the /task confirmation only when its exact row replaces it in this chat.
  useEffect(() => {
    if (
      !error &&
      createdId &&
      data?.some(
        (row, index) => (index === 0 || expanded) && row.kind === "task" && row.id === createdId,
      )
    )
      onTaskVisible?.();
  }, [createdId, data, error, expanded, onTaskVisible]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to reviewed /automation saves while this conversation stays idle.
  useEffect(
    () =>
      subscribeAutomationProposal(() => {
        const proposal = automationProposalSnapshot();
        if (
          proposal?.status === "saved" &&
          proposal.session.id === sessionId &&
          proposal.machine?.environmentId === environmentId
        )
          void refetch();
      }),
    [sessionId, environmentId, refetch],
  );

  const act = async (item: SessionWorkItem, action: SessionWorkAction, key: string) => {
    if (writing.current) return;
    writing.current = true;
    setPending(key);
    setFailure(undefined);
    try {
      await controlSessionWork(
        (method, params) => remoteRequest(machineId, method, params, false, true, environmentId),
        target,
        item,
        action,
      );
    } catch (e) {
      setFailure(presentRemoteError(e, { explicit: true }));
    } finally {
      if (item.kind === "automation") invalidateHostAutomationReads(machineId);
      await refetch();
      writing.current = false;
      setPending(undefined);
    }
  };
  if (error)
    return (
      <InlineError
        inset="row"
        details={failure ?? presentRemoteError(error, { explicit: true })}
        retry={{
          onRetry: () => {
            setFailure(undefined);
            void refetch();
          },
          pending: isFetching,
        }}
      >
        {failure ? t("The action failed. Check the details and retry.") : t("Could not load.")}
      </InlineError>
    );
  if (!data?.length && !failure) return null;
  const statuses: Record<string, [string, StatusTextTone]> = {
    todo: [t("To do"), "idle"],
    queued: [t("Queued"), "idle"],
    planning: [t("Planning"), "running"],
    running: [t("Running"), "running"],
    verifying: [t("Verifying"), "running"],
    review: [t("Review"), "needs-you"],
    "awaiting-approval": [t("Awaiting approval"), "needs-you"],
    blocked: [t("Blocked"), "failed"],
    done: [t("Done"), "done"],
    cancelled: [t("Cancelled"), "idle"],
    pending: [t("Pending"), "idle"],
    input: [t("Needs input"), "needs-you"],
    enabled: [t("Enabled"), "done"],
    paused: [t("Paused"), "idle"],
  };
  const controls = {
    start: [Play, t("Start")],
    retry: [RefreshCw, t("Retry")],
    stop: [Square, t("Stop")],
    runNow: [Play, t("Run now")],
    stopRun: [Square, t("Stop run")],
    pause: [Pause, t("Pause")],
    resume: [Play, t("Resume")],
  } as const;
  const items = data ?? [];
  return (
    <section
      {...surfaceAttributes(
        { frame: "pane", edge: "block-end" },
        "session-work max-h-44 shrink-0 overflow-y-auto px-2 py-1",
      )}
      aria-label={t("Workflows")}
    >
      {(expanded ? items : items.slice(0, 1)).map((item, i) => {
        const [status, tone] = statuses[item.status] ?? [t("Unknown"), "idle"];
        const Icon =
          item.kind === "automation" ? Clock : item.kind === "goal" ? GitBranch : CheckList;
        const openLabel =
          item.kind === "automation"
            ? t("Open automation")
            : item.kind === "goal"
              ? t("Open epic")
              : t("Open task");
        const key = JSON.stringify([item.kind, item.id]);
        return (
          <div key={key} className="session-work-row min-w-0 items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="min-w-0 max-w-full"
              startIcon={<Icon className="icon-sm" />}
              endIcon={<ChevronRight className="icon-xs rtl:rotate-180" />}
              tooltip={item.title}
              aria-label={`${openLabel} · ${item.title}`}
              onClick={() => openItem(item, target)}
            >
              <Text truncate className="block max-w-72">
                {item.title}
              </Text>
            </Button>
            <StatusText tone={tone} wrap>
              {item.status === "enabled" && item.nextRunAt
                ? t("Next run {p0}", {
                    p0: formatDate(item.nextRunAt, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    }),
                  })
                : status}
            </StatusText>
            <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
              {sessionWorkActions(item).map((action) => {
                const [Mark, label] = controls[action];
                return (
                  <Button
                    key={action}
                    size="sm"
                    variant="ghost"
                    startIcon={<Mark className="icon-xs" />}
                    disabled={!!pending}
                    loading={pending === key + action}
                    onClick={() => void act(item, action, key + action)}
                  >
                    {label}
                  </Button>
                );
              })}
              {i === 0 && items.length > 1 ? (
                <Button
                  size="sm"
                  variant="chip"
                  aria-expanded={expanded}
                  aria-label={expanded ? t("Show less") : t("Show all")}
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? t("Show less") : `+${formatNumber(items.length - 1)}`}
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
      {failure ? (
        <InlineError
          details={failure}
          action={{ label: t("Dismiss"), onClick: () => setFailure(undefined) }}
        >
          {t("The action failed. Check the details and retry.")}
        </InlineError>
      ) : null}
    </section>
  );
}
