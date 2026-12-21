import type { AssistantJob } from "../../../../shared/model/host-contracts/assistant";
import { t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { Heading } from "../../../../shared/ui/Heading";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { Text } from "../../../../shared/ui/Text";
import { WorkingIndicator } from "../../../../shared/ui/WorkingIndicator";
import { assistantJobProjectIds } from "../../model/assistantJobs";
import { finished } from "./assistantRoomHelpers";
import styles from "./TodayTab.module.css";

const MAX_TODAY_SESSIONS = 4;

type ActiveJobSession = {
  job: AssistantJob;
  sessionId: string;
};

function activeJobSessions(jobs: ReadonlyArray<AssistantJob>): ActiveJobSession[] {
  const seen = new Set<string>();
  const rows: ActiveJobSession[] = [];
  for (const job of jobs) {
    if (finished(job) || !job.sessionIds.length) continue;
    const sessionId = job.sessionIds.find((id) => !seen.has(id));
    if (!sessionId) continue;
    seen.add(sessionId);
    rows.push({ job, sessionId });
    if (rows.length >= MAX_TODAY_SESSIONS) break;
  }
  return rows;
}

function sessionStatusTone(status: AssistantJob["status"]) {
  if (status === "waiting" || status === "stalled") return "warning" as const;
  if (status === "queued") return "info" as const;
  return "neutral" as const;
}

/** Live active job sessions card shown at the top of Today's right Overview column. */
export function TodaySessionsCard({
  jobs,
  environmentId,
  projectName,
  onOpenSession,
  onOpenAll,
}: {
  jobs: ReadonlyArray<AssistantJob>;
  environmentId?: string;
  projectName: (id: string) => string;
  onOpenSession?: (id: string, environmentId?: string) => void | Promise<void>;
  onOpenAll: () => void;
}) {
  if (!jobs.length) return null;
  const sessions = activeJobSessions(jobs);

  return (
    <section className={styles.sessions} aria-label={t("Active sessions")}>
      <div className={styles.sessionsHead}>
        <Heading size="section" level={2} className={styles.sessionsHeading}>
          {t("Active sessions")}
        </Heading>
        <Button variant="link" size="sm" onClick={onOpenAll}>
          {t("All sessions")}
        </Button>
      </div>
      {sessions.length > 0 ? (
        <ul className={styles.sessionList}>
          {sessions.map(({ job, sessionId }) => {
            const project = assistantJobProjectIds(job)
              .map(projectName)
              .filter(Boolean)
              .join(" · ");
            const isWorking = job.status === "running" || job.status === "planning";
            return (
              <li key={sessionId} className={styles.sessionRow}>
                <span className={styles.sessionMark}>
                  {isWorking ? (
                    <WorkingIndicator size="xs" />
                  ) : (
                    <StatusDot tone={sessionStatusTone(job.status)} />
                  )}
                </span>
                <Text
                  size="secondary"
                  weight="medium"
                  truncate
                  leading="inherit"
                  className={styles.sessionTitle}
                >
                  {job.title}
                </Text>
                {project && (
                  <Badge size="sm" truncate>
                    {project}
                  </Badge>
                )}
                {onOpenSession && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onOpenSession(sessionId, environmentId)}
                  >
                    {t("Open")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <Text as="p" size="caption" tone="muted" leading="inherit" className={styles.muted}>
          {t("No active sessions")}
        </Text>
      )}
    </section>
  );
}
