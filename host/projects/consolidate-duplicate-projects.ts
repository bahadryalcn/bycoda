import { normalizeProjectPath } from "../desktop/project-path";
import { selectCanonicalProject, workFolderKey } from "../domains/projects/work-visibility";
import type { HostStore } from "../store";

export type DuplicateProjectConsolidationCounts = {
  groups: number;
  sessions: number;
  tasks: number;
  epics: number;
  stewards: number;
  automations: number;
  automationEvents: number;
};

function remapRecordKeys<T>(
  record: Record<string, T> | undefined,
  aliasToCanonical: ReadonlyMap<string, string>,
): { value: Record<string, T> | undefined; changed: boolean } {
  if (!record || typeof record !== "object" || Array.isArray(record))
    return { value: record, changed: false };
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, entry] of Object.entries(record)) {
    const mapped = aliasToCanonical.get(key);
    if (!mapped) next[key] = entry;
  }
  for (const [key, entry] of Object.entries(record)) {
    const mapped = aliasToCanonical.get(key);
    if (!mapped) continue;
    changed = true;
    if (!(mapped in next)) next[mapped] = entry;
  }
  return { value: changed ? next : record, changed };
}

/**
 * Safely re-homes existing records from legacy duplicate project rows (e.g. `G:/wallet` and
 * `G:\wallet` on Windows) onto the single canonical project id for each folder. Legacy rows in
 * `projects` stay in place so foreign keys, saved links and `aliasIds` remain valid; running
 * sessions are left untouched and still resolve through alias-aware reads. Idempotent.
 */
export async function consolidateDuplicateProjects(
  store: HostStore,
): Promise<DuplicateProjectConsolidationCounts> {
  const counts: DuplicateProjectConsolidationCounts = {
    groups: 0,
    sessions: 0,
    tasks: 0,
    epics: 0,
    stewards: 0,
    automations: 0,
    automationEvents: 0,
  };
  const all = await store.projects();
  if (all.length < 2) return counts;

  // Group projects that share either the filesystem-normalized path or the cross-platform folder key.
  const groups: (typeof all)[] = [];
  const byKey = new Map<string, number>();
  for (const project of all) {
    const keys = [`path:${normalizeProjectPath(project.cwd)}`, `key:${workFolderKey(project.cwd)}`];
    const matched = [...new Set(keys.map((key) => byKey.get(key)).filter((i) => i !== undefined))];
    let index: number;
    if (matched.length === 0) {
      index = groups.length;
      groups.push([project]);
    } else {
      index = matched[0]!;
      groups[index]!.push(project);
      for (const extra of matched.slice(1)) {
        for (const moved of groups[extra]!) {
          groups[index]!.push(moved);
          byKey.set(`path:${normalizeProjectPath(moved.cwd)}`, index);
          byKey.set(`key:${workFolderKey(moved.cwd)}`, index);
        }
        groups[extra] = [];
      }
    }
    for (const key of keys) byKey.set(key, index);
  }

  const aliasToCanonical = new Map<string, string>();
  for (const rows of groups) {
    if (rows.length < 2) continue;
    counts.groups++;
    const folderKey = workFolderKey(rows[0]!.cwd);
    const canonical = selectCanonicalProject(rows, store.preferredProjectCwd?.(folderKey));
    for (const row of rows) if (row.id !== canonical.id) aliasToCanonical.set(row.id, canonical.id);
  }
  if (aliasToCanonical.size === 0) return counts;

  const aliases = [...aliasToCanonical.keys()];
  const placeholders = aliases.map(() => "?").join(",");

  await store.transaction(async () => {
    const tables = new Set(
      (await store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).map(
        (row) => String(row.name),
      ),
    );

    if (tables.has("opened_projects")) {
      const opened = await store.db
        .prepare(`SELECT project_id FROM opened_projects WHERE project_id IN (${placeholders})`)
        .all(...aliases);
      for (const row of opened) {
        const canonicalId = aliasToCanonical.get(String(row.project_id));
        if (canonicalId)
          await store.db
            .prepare("INSERT OR IGNORE INTO opened_projects VALUES (?)")
            .run(canonicalId);
      }
    }

    if (tables.has("tasks")) {
      const rows = await store.db
        .prepare(
          `SELECT id, value FROM tasks WHERE json_extract(value, '$.projectId') IN (${placeholders})`,
        )
        .all(...aliases);
      for (const row of rows) {
        const parsed = JSON.parse(String(row.value)) as Record<string, unknown>;
        const canonicalId =
          typeof parsed.projectId === "string" ? aliasToCanonical.get(parsed.projectId) : undefined;
        if (!canonicalId) continue;
        parsed.projectId = canonicalId;
        await store.db
          .prepare("UPDATE tasks SET value=? WHERE id=?")
          .run(JSON.stringify(parsed), String(row.id));
        counts.tasks++;
      }
    }

    if (tables.has("goals")) {
      const rows = await store.db.prepare("SELECT id, value FROM goals").all();
      for (const row of rows) {
        const parsed = JSON.parse(String(row.value)) as Record<string, unknown>;
        let changed = false;
        if (typeof parsed.leadProjectId === "string") {
          const mapped = aliasToCanonical.get(parsed.leadProjectId);
          if (mapped) {
            parsed.leadProjectId = mapped;
            changed = true;
          }
        }
        if (Array.isArray(parsed.projectIds)) {
          const remapped = [
            ...new Set(
              parsed.projectIds.map((id) =>
                typeof id === "string" ? (aliasToCanonical.get(id) ?? id) : id,
              ),
            ),
          ];
          if (JSON.stringify(remapped) !== JSON.stringify(parsed.projectIds)) {
            parsed.projectIds = remapped;
            changed = true;
          }
        }
        const workspaces = remapRecordKeys(
          parsed.workspaces as Record<string, unknown> | undefined,
          aliasToCanonical,
        );
        if (workspaces.changed) {
          parsed.workspaces = workspaces.value;
          changed = true;
        }
        const verifyDefaults = parsed.verifyDefaults as
          | { verifyCommand?: Record<string, unknown> }
          | undefined;
        if (
          verifyDefaults &&
          typeof verifyDefaults === "object" &&
          !Array.isArray(verifyDefaults)
        ) {
          const verifyCommand = remapRecordKeys(verifyDefaults.verifyCommand, aliasToCanonical);
          if (verifyCommand.changed) {
            parsed.verifyDefaults = { ...verifyDefaults, verifyCommand: verifyCommand.value };
            changed = true;
          }
        }
        if (changed) {
          await store.db
            .prepare("UPDATE goals SET value=? WHERE id=?")
            .run(JSON.stringify(parsed), String(row.id));
          counts.epics++;
        }
      }
    }

    if (tables.has("stewards")) {
      const rows = await store.db.prepare("SELECT id, value FROM stewards").all();
      const claimed = new Set<string>();
      const parsedRows = rows.map((row) => ({
        id: String(row.id),
        value: JSON.parse(String(row.value)) as Record<string, unknown>,
      }));
      for (const { value } of parsedRows) {
        if (typeof value.projectId === "string" && !aliasToCanonical.has(value.projectId))
          claimed.add(value.projectId);
      }
      for (const { id, value } of parsedRows) {
        const canonicalId =
          typeof value.projectId === "string" ? aliasToCanonical.get(value.projectId) : undefined;
        // Preserve both rows if the canonical project already owns a steward.
        if (!canonicalId || claimed.has(canonicalId)) continue;
        claimed.add(canonicalId);
        value.projectId = canonicalId;
        await store.db
          .prepare("UPDATE stewards SET value=? WHERE id=?")
          .run(JSON.stringify(value), id);
        counts.stewards++;
      }
    }

    if (tables.has("automations")) {
      const rows = await store.db
        .prepare(
          `SELECT id, value FROM automations WHERE json_extract(value, '$.projectId') IN (${placeholders})`,
        )
        .all(...aliases);
      for (const row of rows) {
        const parsed = JSON.parse(String(row.value)) as Record<string, unknown>;
        const canonicalId =
          typeof parsed.projectId === "string" ? aliasToCanonical.get(parsed.projectId) : undefined;
        if (!canonicalId) continue;
        parsed.projectId = canonicalId;
        await store.db
          .prepare("UPDATE automations SET value=? WHERE id=?")
          .run(JSON.stringify(parsed), String(row.id));
        counts.automations++;
      }
    }

    if (tables.has("automation_events")) {
      for (const [aliasId, canonicalId] of aliasToCanonical) {
        const result = await store.db
          .prepare("UPDATE automation_events SET project_id=? WHERE project_id=?")
          .run(canonicalId, aliasId);
        counts.automationEvents += Number(result.changes ?? 0);
      }
    }
  });

  // Session snapshots carry their projectId in JSON, so move idle ones through store.save().
  for (const [aliasId, canonicalId] of aliasToCanonical) {
    const rows = await store.db
      .prepare("SELECT id FROM session_state WHERE project_id=?")
      .all(aliasId);
    for (const row of rows) {
      const id = String(row.id);
      await store.withAuthorityGeneration(id, undefined, async () => {
        const current = await store.session(id);
        if (current.status === "running" || current.projectId !== aliasId) return;
        await store.save(
          { ...current, projectId: canonicalId, revision: current.revision + 1 },
          { type: "session.metadata", patch: {} },
        );
        counts.sessions++;
      });
    }
  }

  return counts;
}
