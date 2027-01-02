import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import { wakeSourceWait } from "../../src/features/sessions/model/sessionWaitRules";

const RECENT_MS = 12 * 60 * 60_000;
const MAX_ROWS = 10;
type WidgetRowKind = "question" | "running" | "failed" | "done";

/** The state the phone's own widget gives this session (`widgetStatus` in the mobile app); null: no row. */
function rowKind(s: HostSessionSummary, waiting: boolean): WidgetRowKind | null {
  if (s.archived || s.delegationParent) return null;
  if (s.needsInput) return "question";
  if (s.status === "running" || waiting || s.issue === "retrying") return "running";
  if (
    s.issue === "failed" ||
    s.status === "interrupted" ||
    s.widgetContext?.failureCategory === "rate_limited"
  )
    return "failed";
  return !s.draft && Number.isFinite(s.widgetContext?.completedAt) ? "done" : null;
}

/** Allowlisted metadata only. Never spread a summary into a push provider payload. */
export function widgetPushPayload(sessions: readonly HostSessionSummary[], now: number) {
  const rows = sessions
    .flatMap((s) => {
      const wait = s.waiting ?? wakeSourceWait(s.wakeSources, now);
      const kind = rowKind(s, !!wait);
      if (!kind) return [];
      const startedAt = s.widgetContext?.startedAt ?? wait?.since;
      return [
        {
          id: s.id,
          projectId: s.projectId,
          kind,
          ...(kind === "question" && s.inputKind ? { inputKind: s.inputKind } : {}),
          // Installed phones refuse the whole update when a running row has another status.
          status: kind === "running" ? ("running" as const) : s.status,
          ...(kind === "running" && wait && s.status !== "running" ? { waiting: true } : {}),
          ...(kind === "running" && Number.isFinite(startedAt) ? { startedAt } : {}),
          updatedAt: s.updatedAt,
        },
      ];
    })
    .filter((s) => s.kind === "running" || s.kind === "question" || now - s.updatedAt <= RECENT_MS);
  // Same order as the phone: a full update drops old failures before work that still runs.
  const rank: Record<WidgetRowKind, number> = { question: 0, running: 1, failed: 2, done: 3 };
  rows.sort(
    (a, b) => rank[a.kind] - rank[b.kind] || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
  );
  const counts = { running: 0, needsInput: 0, failed: 0 };
  for (const row of rows) {
    if (row.kind === "question") counts.needsInput++;
    else if (row.kind === "failed") counts.failed++;
    else if (row.kind === "running") counts.running++;
  }
  // IDs are bounded too, keeping the complete Expo envelope below the 4 KB provider limit.
  const selected = rows
    .slice(0, MAX_ROWS)
    .filter((row) => row.id.length <= 100 && row.projectId.length <= 100);
  while (Buffer.byteLength(JSON.stringify(selected), "utf8") > 2600) selected.pop();
  return { v: 1, at: now, counts, complete: selected.length === rows.length, sessions: selected };
}

/** Timing alone must not trigger pushes. Polling coalesces transitions within each four-second tick. */
export function widgetPushIdentity(payload: ReturnType<typeof widgetPushPayload>): string {
  return JSON.stringify({
    counts: payload.counts,
    complete: payload.complete,
    sessions: payload.sessions.map(({ updatedAt: _updatedAt, ...row }) => row),
  });
}
