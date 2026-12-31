import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import type { SessionRowExtra } from "../../src/shared/model/host-contracts/session-row-extras";
import type { CrewManagedSession } from "../crews/crew-managed-session";

/** Delegated sessions that wait for an approval or an answer; lists of top-level rows omit them. */
export function waitingDelegatedRows(rows: readonly HostSessionSummary[]): HostSessionSummary[] {
  return rows.filter(
    (row) => !!row.delegationParent && row.needsInput === true && !row.draft && !row.archived,
  );
}

/** One project's rows, children included: every ancestor learns which session below it waits. */
export function childInputs(
  rows: readonly HostSessionSummary[],
): Map<string, NonNullable<SessionRowExtra["childInput"]>> {
  const parents = new Map(rows.map((row) => [row.id, row.delegationParent?.parentSessionId]));
  const waiting = waitingDelegatedRows(rows).sort((a, b) => a.updatedAt - b.updatedAt);
  const result = new Map<string, NonNullable<SessionRowExtra["childInput"]>>();
  for (const child of waiting) {
    const seen = new Set([child.id]);
    let parent = parents.get(child.id);
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const known = result.get(parent);
      if (known) known.count++;
      else
        result.set(parent, {
          sessionId: child.id,
          kind: child.inputKind ?? "question",
          count: 1,
        });
      parent = parents.get(parent);
    }
  }
  return result;
}

export function sessionRowExtras(input: {
  projects: readonly (readonly HostSessionSummary[])[];
  crew: ReadonlyMap<string, CrewManagedSession>;
  settledAt: ReadonlyMap<string, number>;
}): Record<string, SessionRowExtra> {
  const extras = new Map<string, SessionRowExtra>();
  const add = (id: string, value: SessionRowExtra) =>
    extras.set(id, { ...extras.get(id), ...value });
  for (const [id, crewManaged] of input.crew) add(id, { crewManaged });
  for (const [id, settledAt] of input.settledAt) add(id, { settledAt });
  for (const rows of input.projects)
    for (const [id, childInput] of childInputs(rows)) add(id, { childInput });
  // Sorted, so the same facts always give the same etag.
  return Object.fromEntries([...extras].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
