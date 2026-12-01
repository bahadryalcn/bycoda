import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  useForegroundQueryFamilyPolling,
  useQueryVisible,
} from "../../../shared/hooks/useQueryVisible";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { InlineError } from "../../../shared/ui/InlineError";
import { Text } from "../../../shared/ui/Text";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import type { RemoteMachine } from "../../connections";
import { cancelEpic, listBoardEpicResults, type BoardEpic } from "../model/epicClient";
import { openWorkBoardAt } from "../model/workBoardRequest";
import { EpicStatusBadge } from "./EpicStatusBadge";

const SESSION_EPICS_QUERY_KEY = ["session-epics"] as const;

/** A cancelled epic stays open until all its tasks stopped, so Cancel can be used again. */
export const epicIsOpen = (epic: BoardEpic) =>
  (epic.status !== "done" && epic.status !== "cancelled") || !!epic.unstoppedTaskIds?.length;

const problem = (epic: BoardEpic, t: ReturnType<typeof useT>) =>
  epic.status === "cancelled" && epicIsOpen(epic)
    ? t("Some tasks did not stop. Cancel the epic again.")
    : epicIsOpen(epic)
      ? (epic.planError ?? epic.error)
      : undefined;

/** Orchestrator epics of one conversation: every open one, or else the newest finished one. */
export function sessionEpics(epics: readonly BoardEpic[], sessionId: string): BoardEpic[] {
  const own = epics
    .filter(
      (epic) =>
        epic.origin?.kind === "session" &&
        epic.origin.sessionId === sessionId &&
        !!epic.origin.messageId,
    )
    .sort((a, b) => b.createdAt - a.createdAt);
  const open = own.filter(epicIsOpen);
  return open.length ? open : own.slice(0, 1);
}

/**
 * What a conversation's Orchestrator messages became. The Host runs the epics, so this shows the
 * same state after a reload. “Open epic” shows this epic on the Work board, with its plan to
 * approve, its task sessions and each task's own Stop.
 */
export function SessionEpics({
  machine,
  sessionId,
  latestRowId,
}: {
  machine: RemoteMachine;
  /** The conversation's id on that Host. */
  sessionId: string;
  /** The conversation's newest info row. A new epic adds one, so a new id reads the epics again. */
  latestRowId?: string;
}) {
  const t = useT();
  const client = useQueryClient();
  const visible = useQueryVisible();
  const { confirm, dialog } = useConfirm();
  const [stopping, setStopping] = useState("");
  const [stopProblem, setStopProblem] = useState("");
  const { data } = useQuery({
    queryKey: [...SESSION_EPICS_QUERY_KEY, machine.id, machine.environmentId, latestRowId ?? ""],
    queryFn: async () => {
      const [result] = await listBoardEpicResults([machine]);
      const loadProblem =
        result?.status === "error"
          ? (presentRemoteError(result.failure ?? result.error, { explicit: true }) ?? undefined)
          : undefined;
      return { epics: result?.data ?? [], loadProblem };
    },
    placeholderData: keepPreviousData,
    enabled: visible,
  });
  const epics = sessionEpics(data?.epics ?? [], sessionId);
  // Polls only for an open epic or after a failed read.
  useForegroundQueryFamilyPolling(SESSION_EPICS_QUERY_KEY, 15_000, {
    enabled: !!data?.loadProblem || epics.some(epicIsOpen),
  });
  if (!epics.length) return null;

  const stop = async (epic: BoardEpic) => {
    const confirmed = await confirm({
      title: t("Cancel epic"),
      message: t("Cancel the epic “{p0}”? Its running tasks are stopped; their branches stay.", {
        p0: epic.title,
      }),
      confirmLabel: t("Cancel epic"),
    });
    if (!confirmed) return;
    setStopProblem("");
    setStopping(epic.id);
    try {
      await cancelEpic(epic);
    } catch (reason) {
      setStopProblem(presentRemoteError(reason, { explicit: true }) ?? "");
    }
    setStopping("");
    // Read the Host's state again, also when the answer to the cancel was lost.
    await client.invalidateQueries({ queryKey: SESSION_EPICS_QUERY_KEY });
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      {epics.map((epic) => (
        <div
          key={epic.id}
          role="group"
          aria-label={epic.title}
          className="flex min-w-0 flex-wrap items-center gap-2"
        >
          <Text as="span" truncate tone="inherit" className="min-w-0 flex-1">
            {epic.title}
          </Text>
          <EpicStatusBadge status={epic.status} />
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              openWorkBoardAt({ epic: { machineId: epic.machineId, epicId: epic.id } })
            }
          >
            {t("Open epic")}
          </Button>
          {epicIsOpen(epic) ? (
            <Button
              size="xs"
              variant="ghost"
              tone="danger"
              loading={stopping === epic.id}
              onClick={() => {
                stop(epic).catch((reason: unknown) => {
                  setStopProblem(presentRemoteError(reason, { explicit: true }) ?? "");
                });
              }}
            >
              {t("Cancel epic")}
            </Button>
          ) : null}
          {problem(epic, t) ? (
            <InlineError className="basis-full">{problem(epic, t)}</InlineError>
          ) : null}
        </div>
      ))}
      {data?.loadProblem ? <InlineError>{data.loadProblem}</InlineError> : null}
      {stopProblem ? <InlineError>{stopProblem}</InlineError> : null}
      {dialog}
    </div>
  );
}
