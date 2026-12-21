import { errorText } from "../../../../shared/lib/errors";
import { Skeleton, SkeletonBar } from "../../../../shared/ui/Skeleton";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { useEffect, useEffectEvent, useState } from "react";
import type { AssistantActivity } from "../../../../shared/model/host-contracts/assistant";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Timeline } from "../../../../shared/ui/Timeline";
import { ExternalLink } from "../../../../shared/ui/icons";
import { stripAssistantEventMarkers } from "../../model/assistantEventMarkers";
import { assistantActivityLabel } from "../AssistantHistory";
import styles from "./Jobs.module.css";
import type { OwnerRequest } from "./assistantRoomHelpers";
import { loadJobActivity } from "./jobActivityLoad";

type ActivityResult =
  | { status: "ready"; items: AssistantActivity[]; now: number }
  | { status: "error"; message: string };
type ActivityState = { status: "loading" } | ActivityResult;

function activityTone(item: AssistantActivity): "neutral" | "success" | "danger" {
  const outcome = item.operation?.outcome ?? "";
  if (
    /fail|error|problem|unknown|refused/i.test(item.kind) ||
    /fail|error|unknown|refused/i.test(outcome)
  )
    return "danger";
  if (/completed|done|finished|saved|created/i.test(item.kind) || outcome === "completed")
    return "success";
  return "neutral";
}

function activityMeta(item: AssistantActivity): string | undefined {
  if (/fail|error/i.test(item.kind)) return t("This step failed.");
  if (/problem|unknown|refused/i.test(item.kind)) return assistantActivityLabel(item.kind);
  if (item.operation?.tool && item.operation?.target)
    return `${item.operation.tool} · ${item.operation.target}`;
  return undefined;
}

/** The job's activity log: chronological day-grouped timeline with status tones and session links. */
export function JobDetailActivity({
  jobId,
  request,
  onOpenSession,
}: {
  jobId: string;
  request: OwnerRequest;
  onOpenSession?: (sessionId: string) => void;
}) {
  const [result, setResult] = useState<{ key: string; value: ActivityResult } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${jobId}:${attempt}`;
  const state: ActivityState = result?.key === key ? result.value : { status: "loading" };
  // The Room recreates `request` on every render and a read can render the Room again, so the
  // read runs per job and retry only; the event always calls the latest request helper.
  const load = useEffectEvent((id: string) => loadJobActivity(request, id));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads the job activity log when the job ID or retry attempt changes.
  useEffect(() => {
    let live = true;
    load(jobId).then(
      (items) => {
        if (live) setResult({ key, value: { status: "ready", items, now: Date.now() } });
      },
      (cause: unknown) => {
        if (live)
          setResult({
            key,
            value: {
              status: "error",
              message: errorText(cause),
            },
          });
      },
    );
    return () => {
      live = false;
    };
  }, [jobId, key]);

  if (state.status === "loading")
    return (
      <Skeleton
        label={t("Loading…")}
        placeholder={
          <div className="grid w-full gap-3">
            <SkeletonBar width="4.5rem" height="0.75rem" />
            {[
              { time: "3.5rem", title: "72%" },
              { time: "3rem", title: "84%" },
              { time: "3.5rem", title: "60%" },
            ].map((row, index) => (
              <div key={index} className="flex items-start gap-3">
                <SkeletonBar shape="pill" width="0.5rem" height="0.5rem" className="mt-1" />
                <div className="grid min-w-0 flex-1 gap-1.5">
                  <SkeletonBar width={row.time} height="0.625rem" />
                  <SkeletonBar width={row.title} height="0.75rem" />
                </div>
              </div>
            ))}
          </div>
        }
      />
    );
  if (state.status === "error")
    return (
      <InlineError
        details={state.message}
        retry={{ onRetry: () => setAttempt((value) => value + 1) }}
      >
        {t("Could not load job details.")}
      </InlineError>
    );
  if (!state.items.length)
    return (
      <EmptyState
        size="inline"
        kind="empty"
        className={styles.muted}
        description={t("No activity yet")}
      />
    );
  return (
    <Timeline
      label={t("Activity")}
      now={state.now}
      events={state.items.map((item) => ({
        id: item.id,
        at: item.createdAt,
        title: stripAssistantEventMarkers(item.summary),
        meta: activityMeta(item),
        tone: activityTone(item),
        actions:
          item.sessionId && onOpenSession ? (
            <Button
              variant="ghost"
              size="xs"
              startIcon={<ExternalLink className="icon-sm" aria-hidden />}
              onClick={() => onOpenSession(item.sessionId!)}
            >
              {t("Open session")}
            </Button>
          ) : undefined,
      }))}
    />
  );
}
