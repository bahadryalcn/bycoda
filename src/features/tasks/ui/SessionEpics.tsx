import { useQuery, useQueryClient } from "@tanstack/react-query";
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

const finished = (epic: BoardEpic) => epic.status === "done" || epic.status === "cancelled";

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
  const open = own.filter((epic) => !finished(epic));
  return open.length ? open : own.slice(0, 1);
}

/**
 * What a conversation's Orchestrator messages became. The Host runs the epics, so this shows the
 * same state after a reload. Plans are reviewed and approved on the Work board.
 */
export function SessionEpics({
  machine,
  sessionId,
}: {
  machine: RemoteMachine;
  /** The conversation's id on that Host. */
  sessionId: string;
}) {
  const t = useT();
  const client = useQueryClient();
  const visible = useQueryVisible();
  const { confirm, dialog } = useConfirm();
  const [stopping, setStopping] = useState("");
  const [error, setError] = useState("");
  useForegroundQueryFamilyPolling(SESSION_EPICS_QUERY_KEY, 15_000);
  const { data } = useQuery({
    queryKey: [...SESSION_EPICS_QUERY_KEY, machine.id, machine.environmentId],
    queryFn: async () => (await listBoardEpicResults([machine])).flatMap((result) => result.data),
    enabled: visible,
  });
  const epics = sessionEpics(data ?? [], sessionId);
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
    setError("");
    setStopping(epic.id);
    try {
      await cancelEpic(epic);
    } catch (reason) {
      setError(presentRemoteError(reason, { explicit: true }) ?? "");
    }
    setStopping("");
    // Read the Host's state again, also when the answer to the cancel was lost.
    await client.invalidateQueries({ queryKey: SESSION_EPICS_QUERY_KEY });
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      {epics.map((epic) => (
        <div key={epic.id} className="flex min-w-0 flex-wrap items-center gap-2">
          <Text as="span" truncate tone="inherit" className="min-w-0 flex-1">
            {epic.title}
          </Text>
          <EpicStatusBadge status={epic.status} />
          <Button size="xs" variant="ghost" onClick={() => openWorkBoardAt({})}>
            {t("Open Work board")}
          </Button>
          {finished(epic) ? null : (
            <Button
              size="xs"
              variant="ghost"
              tone="danger"
              loading={stopping === epic.id}
              onClick={() => {
                stop(epic).catch((reason: unknown) => {
                  setError(presentRemoteError(reason, { explicit: true }) ?? "");
                });
              }}
            >
              {t("Cancel epic")}
            </Button>
          )}
        </div>
      ))}
      {error ? <InlineError>{error}</InlineError> : null}
      {dialog}
    </div>
  );
}
