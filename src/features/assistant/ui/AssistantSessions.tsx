import type { ReactNode } from "react";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text, textAttributes } from "../../../shared/ui/Text";
import type { AssistantJob } from "../../../shared/model/host-contracts/assistant";
import { formatNumber, t } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { ActionHost, InlineAction } from "../../../shared/ui/ActionHost";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { Meter, type MeterTone } from "../../../shared/ui/Meter";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { StatusText } from "../../../shared/ui/StatusText";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { ExternalLink } from "../../../shared/ui/icons";
import {
  workerContextAction,
  type WorkerContextSettings,
} from "../../../shared/model/assistantContext";
import { contextPercent, formatTokens } from "../../sessions/model/contextUsage";
import { useAssistantSession } from "../model/assistantSessions";
import { AssistantManagedBadge } from "../../sessions/ui/AssistantManagedBadge";
import { HarnessIcon } from "../../sessions/public/HarnessIcon";
import { useModelSource } from "../../sessions/public/modelSource";
import styles from "./AssistantView.module.css";
import sessionStyles from "./AssistantSessions.module.css";
import { assistantJobProjectIds } from "../model/assistantJobs";

/** Matches a job status against the Sessions filter, including the grouped `working` bucket. */
export function matchesSessionJobFilter(status: string, filter: string): boolean {
  if (!filter) return true;
  if (filter === "working") return ["planning", "running", "stalled", "working"].includes(status);
  return status === filter;
}

export function AssistantSessions({
  jobs,
  contextSettings,
  query,
  filter,
  environmentId,
  projectName,
  headerActions,
  onOpenSession,
  onJobs,
  onReset,
}: {
  jobs: readonly AssistantJob[];
  contextSettings?: WorkerContextSettings;
  query: string;
  filter: string;
  environmentId?: string;
  projectName: (id: string) => string;
  headerActions?: ReactNode;
  onOpenSession?: (id: string, environmentId?: string) => void | Promise<void>;
  onJobs?: () => void;
  onReset?: () => void;
}) {
  const entries = jobs
    .flatMap((job) => job.sessionIds.map((id) => ({ id, job })))
    .filter(
      ({ id, job }) =>
        matchesSessionJobFilter(job.status, filter) &&
        (!query.trim() ||
          `${id}\n${job.title}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
    );
  const groups: { job: AssistantJob; ids: string[] }[] = [];
  for (const { id, job } of entries) {
    const group = groups.find((value) => value.job.id === job.id);
    if (group) group.ids.push(id);
    else groups.push({ job, ids: [id] });
  }
  const filtered = Boolean(query.trim() || filter);
  return (
    <section className={sessionStyles.panel}>
      <div className={sessionStyles.panelHead}>
        <SectionLabel as="h2" count={entries.length}>
          {t("Job sessions")}
        </SectionLabel>
        {headerActions}
      </div>
      {groups.map(({ job, ids }) => (
        <div
          key={job.id}
          className={sessionStyles.group}
          role="group"
          aria-label={job.title}
          data-assistant-session-group={job.id}
        >
          <div className={sessionStyles.groupHead}>
            <Text weight="medium" leading="inherit" truncate className={sessionStyles.groupTitle}>
              {job.title}
            </Text>
            <Badge size="sm">{assistantJobProjectIds(job).map(projectName).join(" · ")}</Badge>
          </div>
          {ids.map((id) => (
            <ManagedSessionRow
              key={`${job.id}:${id}`}
              id={id}
              job={job}
              contextSettings={contextSettings}
              projectName={projectName}
              environmentId={environmentId}
              onOpenSession={onOpenSession}
            />
          ))}
        </div>
      ))}
      {!entries.length && (
        <EmptyState
          context="panel"
          kind={filtered ? "filtered" : "empty"}
          illustration={filtered ? "search-empty" : "no-sessions"}
          title={filtered ? t("No matching sessions") : t("No sessions from assistant jobs yet")}
          description={
            filtered
              ? t("Try a different search or clear the filters.")
              : t("Sessions that assistant jobs start appear here with their context usage.")
          }
          resetLabel={t("Clear filters")}
          onReset={filtered ? onReset : undefined}
          action={!filtered && onJobs ? { label: t("View jobs"), onClick: onJobs } : undefined}
        />
      )}
    </section>
  );
}

/**
 * One job session in fixed columns: name and provider, job · project, last activity, context meter with its
 * reason, status and the open action. Unknown usage shows an empty track and its text, never "Context ready".
 */
function ManagedSessionRow({
  id,
  job,
  contextSettings,
  projectName,
  environmentId,
  onOpenSession,
}: {
  id: string;
  job: AssistantJob;
  contextSettings?: WorkerContextSettings;
  projectName: (id: string) => string;
  environmentId?: string;
  onOpenSession?: (id: string, environmentId?: string) => void | Promise<void>;
}) {
  const { record, error, loading, refresh } = useAssistantSession(
    id,
    assistantJobProjectIds(job),
    environmentId,
  );
  const source = useModelSource();
  const current = error ? null : record;
  const project = current
    ? projectName(current.projectId)
    : assistantJobProjectIds(job).map(projectName).join(" · ");
  const usage = current?.session.context;
  const used = usage && Number.isFinite(usage.used) && usage.used >= 0 ? usage.used : undefined;
  const window =
    usage?.window && Number.isFinite(usage.window) && usage.window > 0 ? usage.window : undefined;
  const percent = used === undefined ? null : contextPercent({ used, window });
  const action = workerContextAction(used, window, contextSettings);
  const tone: MeterTone =
    action === "handoff" ? "danger" : action === "compact" ? "warning" : "neutral";
  const reason =
    action === "handoff"
      ? t("Handoff required before the next message")
      : action === "compact"
        ? t("Compaction required before the next message")
        : t("Context ready");
  const initialLoad = loading && !record && !error;
  const status = current?.status;
  const sessionModel = current?.session;
  const model = sessionModel?.harness
    ? source.resolve(sessionModel.harness, sessionModel.model)
    : null;
  const statusLabel =
    status === "running"
      ? t("Running")
      : status === "interrupted"
        ? t("Interrupted")
        : status === "idle"
          ? t("Idle")
          : loading
            ? t("Loading…")
            : t("Unknown");
  return (
    <ActionHost
      {...surfaceAttributes({ frame: "pane", edge: "block-end" }, sessionStyles.jobRow)}
      data-assistant-session={id}
    >
      <div className={sessionStyles.jobText}>
        {initialLoad ? (
          <Skeleton lines={2} label={t("Loading session")} className={sessionStyles.skeleton} />
        ) : (
          <>
            <span className={sessionStyles.titleLine}>
              <Text as="strong" size="body" tone="inherit" weight="medium" leading="inherit">
                {record?.session.title || id}
              </Text>
              {model && (
                <span
                  {...textAttributes({ size: "caption", leading: "inherit" }, sessionStyles.model)}
                  data-session-model
                >
                  <HarnessIcon harness={model.harness} size="xs" />
                  <Text
                    size="inherit"
                    tone="inherit"
                    leading="inherit"
                    truncate
                    className={sessionStyles.modelName}
                  >
                    {model.name}
                  </Text>
                </span>
              )}
            </span>
            {!current && (
              <Text
                as="p"
                size="caption"
                tone="secondary"
                leading="inherit"
                className={sessionStyles.caption}
              >
                {project}
              </Text>
            )}
          </>
        )}
        {current && (
          <Text size="caption" tone="secondary" className={sessionStyles.muted}>
            {t("Last activity")} <Timestamp value={current.updatedAt} />
          </Text>
        )}
        {error && (
          <InlineError
            {...surfaceAttributes({ frame: "pane", edge: "block-end" }, styles.feedback)}
            details={error}
            retry={{ onRetry: () => void refresh(), pending: loading }}
          >
            {t("Could not load this session.")}
          </InlineError>
        )}
      </div>
      <div className={sessionStyles.jobMeter}>
        {initialLoad ? (
          <Skeleton
            label={t("Loading context usage")}
            className={sessionStyles.skeleton}
            placeholder={
              <div className="grid w-full gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <SkeletonBar width="5.5rem" height="0.625rem" />
                  <SkeletonBar width="2rem" height="0.625rem" />
                </div>
                <SkeletonBar width="100%" height="0.375rem" shape="pill" />
                <SkeletonBar width="60%" height="0.625rem" />
              </div>
            }
          />
        ) : (
          <>
            <div
              {...textAttributes(
                { size: "caption", tone: "secondary", leading: "inherit" },
                sessionStyles.meterHead,
              )}
            >
              <span>{t("Context usage")}</span>
              {percent !== null && (
                <Text
                  as="span"
                  size="inherit"
                  tone={tone === "danger" || tone === "warning" ? tone : "secondary"}
                  weight="medium"
                  leading="inherit"
                >
                  {formatNumber(percent / 100, { style: "percent" })}
                </Text>
              )}
            </div>
            <Meter
              label={t("Context usage")}
              value={percent}
              tone={tone}
              valueText={
                used !== undefined && window !== undefined
                  ? `${formatTokens(used)} / ${formatTokens(window)}`
                  : undefined
              }
            />
            {percent === null && (
              <Text size="caption" tone="secondary" className={sessionStyles.muted}>
                {used === undefined
                  ? t("Context usage unavailable")
                  : t("{p0} tokens · Context window unknown", { p0: formatTokens(used) })}
              </Text>
            )}
            {percent !== null && current && (
              <Text size="caption" tone="secondary" className={sessionStyles.muted}>
                {reason}
              </Text>
            )}
          </>
        )}
      </div>
      <div className={sessionStyles.jobStatus}>
        <AssistantManagedBadge management={current?.session.managedBy} compact />
        <StatusText
          tone={status === "interrupted" ? "needs-you" : status === "running" ? "running" : "idle"}
          icon={
            status === "running" ? (
              <WorkingIndicator className={sessionStyles.indicator} />
            ) : undefined
          }
        >
          {statusLabel}
        </StatusText>
      </div>
      {onOpenSession && (
        <InlineAction
          label={t("Open session")}
          onClick={() => {
            const expected = record?.environmentId ?? environmentId;
            return expected ? onOpenSession(id, expected) : onOpenSession(id);
          }}
        >
          <ExternalLink className="icon-sm" aria-hidden="true" />
        </InlineAction>
      )}
    </ActionHost>
  );
}
