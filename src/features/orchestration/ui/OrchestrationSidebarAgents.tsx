import { errorText } from "../../../shared/lib/errors";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { InlineError } from "../../../shared/ui/InlineError";
import { Button } from "../../../shared/ui/Button";
import { t, useLocale } from "../../../shared/i18n";
import { useContext, useId, useRef, useState, useSyncExternalStore } from "react";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { modelDisplayName } from "../../sessions/public/modelDisplayName";
import { orchestrator } from "../model/orchestration";
import {
  orchestrationTaskLabelCode,
  type OrchestrationSummary,
} from "../model/orchestrationSummary";
import { orchestrationTaskLabelText } from "./orchestrationTaskLabelText";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { OrchestrationActions, OrchestrationWorkers } from "./OrchestrationActions";
import { Check, CircleAlert } from "../../../shared/ui/icons";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";

export function OrchestrationSidebarAgents({
  leadId,
  summary,
}: {
  leadId: string;
  summary: OrchestrationSummary;
}) {
  useLocale();
  const actions = useContext(OrchestrationActions);
  const workers = useContext(OrchestrationWorkers);
  const runs = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.snapshot,
    orchestrator.snapshot,
  );
  const [error, setError] = useState<{ title: string; detail: string }>();
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const pending = pendingAction !== null;
  const inFlight = useRef(false);
  // Rows expand independently, so several agents can be watched side by side.
  // Revealing a worker from its toast opens that row without closing others.
  const revealed = workers.selectedId;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(revealed ? [revealed] : []),
  );
  const [seenRevealed, setSeenRevealed] = useState(revealed);
  if (revealed !== seenRevealed) {
    setSeenRevealed(revealed);
    if (revealed && !expanded.has(revealed)) setExpanded(new Set(expanded).add(revealed));
  }
  const toggle = (sessionId: string, isOpen: boolean) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (isOpen) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
    if (isOpen && revealed === sessionId) workers.inspect(null);
  };
  // A saved run has no live entry, so the card stays read-only after a reload.
  const reasonId = useId();
  const run = runs.find((entry) => entry.leadId === leadId);
  const stopping = !!run?.tasks.some(
    (task) => task.status === "running" || task.status === "cancelling",
  );
  const resumeBlocker = run?.status === "paused" ? orchestrator.resumeBlocker(leadId) : undefined;
  const leadBusy = run?.status === "paused" && orchestrator.resumeLeadBusy(leadId);
  const perform = async (key: string, label: string, operation: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPendingAction(key);
    setError(undefined);
    try {
      await operation();
    } catch (reason) {
      setError({ title: t("{p0} failed", { p0: label }), detail: errorText(reason) });
    } finally {
      inFlight.current = false;
      setPendingAction(null);
    }
  };
  const done = summary.tasks.filter((task) => task.status === "completed").length;
  // Sits inside an already-lit row, so it needs its own surface to read as a
  // button rather than as another line of text.
  return (
    <div className="relative mt-1.5">
      <Text as="div" size="caption" tone="secondary" className="mb-0.5 px-0.5 tabular-nums">
        {t("{p0}/{p1} done", { p0: done, p1: summary.tasks.length })}
      </Text>
      {/*
        Offset by the rows' own padding so a chevron lands on the card's
        content edge, under the harness icon of the header above.

        No height cap and no scroller: the card grows with whatever the user
        expanded, and the sidebar it sits in does the only scrolling. Nesting
        a second scroll region here made rows clip mid-line.
      */}
      <div
        className="-mx-2 flex touch-pan-y flex-col gap-0"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {summary.tasks.map((task) => {
          // Something waiting on an answer opens itself; it cannot be missed.
          const open = expanded.has(task.sessionId) || !!task.needsInput;
          const live = run?.tasks.find((entry) => entry.sessionId === task.sessionId);
          const labelCode = orchestrationTaskLabelCode(task, summary);
          const label = orchestrationTaskLabelText(labelCode);
          const working = labelCode === "working";
          // A saved provider model may not be in this window's catalog yet.
          // Keep its identity instead of substituting the harness default.
          const model = modelDisplayName(task.model, task.harness);
          return (
            <div
              key={task.sessionId}
              data-orchestration-agent={task.sessionId}
              // Expanding lights the whole row, header and detail together.
              {...surfaceAttributes({ radius: "row", variant: open ? "selected" : "page" })}
            >
              <Button
                variant="item"
                type="button"
                aria-label={t("Agent details: {p0}", { p0: task.title })}
                fullWidth
                className="min-w-0"
                selected={open}
                expanded={open}
                chevron="start"
                onClick={() => toggle(task.sessionId, open)}
              >
                <HarnessIcon harness={task.harness} className="icon-sm shrink-0" />
                <Text
                  size="caption"
                  tone="secondary"
                  leading="snug"
                  truncate={!open}
                  wrap={open ? "anywhere" : undefined}
                  className="min-w-0 flex-1"
                >
                  {task.title}
                </Text>
                <Text
                  size="caption"
                  tone={
                    task.status === "failed"
                      ? "danger"
                      : task.needsInput ||
                          task.status === "blocked" ||
                          task.status === "interrupted"
                        ? "warning"
                        : working
                          ? "accent"
                          : task.status === "completed"
                            ? "success"
                            : "secondary"
                  }
                  className="flex shrink-0 items-center gap-1"
                >
                  {task.needsInput ||
                  task.status === "failed" ||
                  task.status === "blocked" ||
                  task.status === "interrupted" ? (
                    <CircleAlert className="icon-xs" strokeWidth={1.75} />
                  ) : working ? (
                    <WorkingIndicator />
                  ) : task.status === "completed" ? (
                    <Check className="icon-xs" strokeWidth={2} />
                  ) : null}
                  <span>{label}</span>
                </Text>
              </Button>
              {/* Indented to the title's column: the icon slot and its gap. */}
              {open && (
                <div className="space-y-2 pb-3 ps-6 pe-2">
                  <Text
                    as="p"
                    size="caption"
                    tone="secondary"
                    className="flex min-w-0 flex-wrap items-start gap-1.5"
                  >
                    <ModelLabel model={task.model} harness={task.harness} name={model} wrap />
                  </Text>
                  {live?.error && (
                    <InlineError details={live.error}>{t("Task failed")}</InlineError>
                  )}
                  <div className="flex flex-wrap items-center gap-1">
                    {workers.openDetails && (
                      <Button
                        variant="ghost"
                        type="button"
                        tooltip={t("Open this agent beside the orchestrator")}
                        onClick={() =>
                          workers.openDetails?.({
                            sessionId: task.sessionId,
                            leadId,
                            title: task.title,
                            harness: task.harness,
                          })
                        }
                      >
                        {t("See details")}
                      </Button>
                    )}
                    {live && ["queued", "running"].includes(live.status) && (
                      <Button
                        variant="ghost"
                        type="button"
                        disabled={pending}
                        loading={pendingAction === `cancel:${live.id}`}
                        onClick={() =>
                          void perform(`cancel:${live.id}`, t("Stop task"), () =>
                            orchestrator.cancelTask(leadId, live.id),
                          )
                        }
                      >
                        {t("Stop task")}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {error ? (
        <Alert
          tone="danger"
          title={error.title}
          extra={<ErrorDetails title={error.title} detail={error.detail} />}
        />
      ) : run?.error ? (
        <Alert
          tone="danger"
          title={t("Orchestration failed")}
          extra={<ErrorDetails title={t("Orchestration failed")} detail={run.error} />}
        />
      ) : null}
      {/* Stopping a run belongs to the composer, which stops the lead and its
          agents together. Resume has no other home, so it stays. */}
      {run?.status === "paused" && (
        <div {...surfaceAttributes({ frame: "pane", edge: "top" }, "mt-1.5 space-y-1.5 pt-1.5")}>
          {resumeBlocker && (
            <Text
              as="p"
              id={`${reasonId}-blocker`}
              size="caption"
              tone="warning"
              leading="relaxed"
              className="px-0.5"
            >
              {t("{p0} is still running in this project.", {
                p0: resumeBlocker.title || t("Another conversation"),
              })}
            </Text>
          )}
          {stopping || leadBusy ? (
            <Text
              as="p"
              id={`${reasonId}-wait`}
              size="caption"
              tone="warning"
              leading="relaxed"
              className="px-0.5"
            >
              {stopping
                ? t("Stopping interrupted work before this run can resume.")
                : t(
                    "Waiting for the lead's interrupted turn to finish before this run can resume.",
                  )}
            </Text>
          ) : null}
          <div className="-me-1.5 flex items-center justify-end gap-1">
            {resumeBlocker && actions && (
              <Button
                variant="ghost"
                type="button"
                disabled={pending}
                onClick={() => actions.open(resumeBlocker.id)}
              >
                {t("Open blocker")}
              </Button>
            )}
            <Button
              variant="ghost"
              type="button"
              disabled={pending || stopping || leadBusy || !!resumeBlocker}
              aria-describedby={
                [
                  resumeBlocker && `${reasonId}-blocker`,
                  (stopping || leadBusy) && `${reasonId}-wait`,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              loading={pendingAction === "resume"}
              // The paragraphs above already say why Resume waits, so only the enabled state hints.
              tooltip={
                stopping || leadBusy || resumeBlocker
                  ? undefined
                  : t(
                      "Resume continues interrupted workers from their retained checkouts and starts queued work. Policy-blocked tasks stay stopped for review.",
                    )
              }
              onClick={() =>
                void perform("resume", t("Resume"), () =>
                  orchestrator.start(leadId, run.allowedHarnesses, run.maxWorkers),
                )
              }
            >
              {t("Resume")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
