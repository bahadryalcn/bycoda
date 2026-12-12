import type { HostStore } from "../store";
import { assertDomainAuthority, type HostDomainContext } from "../domains/context";
import {
  createWorkAccess,
  requireWorkVisibility,
  visibleWorkProject,
  visibleWorkEpic,
  type WorkVisibilityLoader,
} from "../domains/projects/work-visibility";
import {
  SessionWorkParamsSchema,
  SessionWorkResultSchema,
  type SessionWorkItem,
} from "../../src/shared/model/host-contracts/work-draft";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import type { HostEpic } from "../../src/features/tasks/model/hostEpics";
import type {
  HostAutomation,
  HostAutomationRun,
} from "../../src/shared/model/host-contracts/automations";
import { ACTIVE_RUN_SELECTION } from "../automations/automations";
import { taskRequiresInstructions } from "../../src/features/tasks/model/taskRules";

/** Read by creation session, never by a worker's session or text in a transcript. */
export function sessionWorkReader(
  store: HostStore,
  ready: readonly Promise<void>[],
  visibility?: WorkVisibilityLoader,
) {
  return async (params: unknown, context: HostDomainContext): Promise<SessionWorkItem[]> => {
    await assertDomainAuthority(context);
    const { projectId, sessionId } = SessionWorkParamsSchema.parse(params);
    const access = createWorkAccess(visibility, context);
    requireWorkVisibility(visibleWorkProject(await access.admit(), projectId));
    access.touch([projectId]);
    await Promise.all(ready);
    const rows = await store.db
      .prepare(`
      SELECT 'task' kind,value,NULL AS active_run FROM tasks
        WHERE json_extract(value,'$.origin.sessionId')=? AND json_extract(value,'$.origin.kind')='session'
          AND json_extract(value,'$.projectId')=? AND json_extract(value,'$.goalId') IS NULL
      UNION ALL
      SELECT 'goal',value,NULL FROM goals
        WHERE json_extract(value,'$.origin.sessionId')=? AND json_extract(value,'$.origin.kind')='session'
          AND json_extract(value,'$.leadProjectId')=?
      UNION ALL
      SELECT 'automation',a.value,(SELECT value FROM automation_runs WHERE automation_id=a.id AND ${ACTIVE_RUN_SELECTION})
        FROM automation_sessions s JOIN automations a ON a.id=s.automation_id
        WHERE s.session_id=? AND json_extract(a.value,'$.projectId')=?
    `)
      .all(sessionId, projectId, sessionId, projectId, sessionId, projectId);
    const scope = await access.latest();
    requireWorkVisibility(visibleWorkProject(scope, projectId));
    const items: SessionWorkItem[] = [];
    for (const row of rows) {
      const record = JSON.parse(String(row.value));
      if (row.kind === "automation") {
        const a = record as HostAutomation;
        const run = row.active_run
          ? (JSON.parse(String(row.active_run)) as HostAutomationRun)
          : undefined;
        items.push({
          kind: "automation",
          id: a.id,
          title: a.name,
          updatedAt: a.updatedAt,
          enabled: a.enabled,
          status: run?.needsInput ? "input" : (run?.status ?? (a.enabled ? "enabled" : "paused")),
          ...(run ? { runId: run.id } : {}),
          ...(a.enabled && !a.trigger && a.nextRunAt > 0 ? { nextRunAt: a.nextRunAt } : {}),
        });
      } else {
        const work = record as HostTask | HostEpic;
        if (row.kind === "goal") {
          const epic = work as HostEpic;
          if (!visibleWorkEpic(scope, epic)) continue;
          access.touch(epic.projectIds);
        }
        const needsInput = row.kind === "task" && taskRequiresInstructions(work as HostTask);
        items.push({
          kind: row.kind === "task" ? "task" : "goal",
          id: work.id,
          title: work.title,
          status: needsInput ? "input" : work.status,
          updatedAt: work.updatedAt,
        });
      }
    }
    await assertDomainAuthority(context);
    if (access.scope) context.retainResultAuthority?.(access.retained);
    return SessionWorkResultSchema.parse(
      items.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
    );
  };
}
