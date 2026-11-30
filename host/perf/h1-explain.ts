import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export type SqlEntry = { count: number; sample: string };

export class SqlCollector {
  readonly map = new Map<string, SqlEntry>();
  merge(from: Map<string, SqlEntry>): void {
    for (const [key, entry] of from) {
      const own = this.map.get(key);
      if (own) own.count += entry.count;
      else this.map.set(key, { ...entry });
    }
  }
}

export type PlanRow = {
  statement: string;
  ranTimes: number;
  plan: string[];
  fullScans: Array<{ table: string; rows: number; viaIndex: boolean }>;
  tempBtrees: string[];
  flagged: boolean;
  error?: string;
};

const skip =
  /^\s*(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA|CREATE|DROP|ALTER|VACUUM|ANALYZE|EXPLAIN)\b/i;

/**
 * EXPLAIN QUERY PLAN of every distinct statement the scenarios ran, on a copy of the seeded
 * database opened read-only. Statements are shown with `?` placeholders; bound values are
 * never recorded by the harness, so none can be printed.
 */
export function explainStatements(
  collector: SqlCollector,
  dbPath: string,
  scratch: string,
  rowLimit = 1000,
) {
  if (!existsSync(dbPath)) return { error: "seeded database is missing", rows: [] as PlanRow[] };
  mkdirSync(scratch, { recursive: true });
  const copy = join(scratch, "explain.db");
  copyFileSync(dbPath, copy);
  for (const suffix of ["-wal", "-shm"])
    if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, copy + suffix);
  const db = new DatabaseSync(copy, { readOnly: true });
  const counts = new Map<string, number>();
  const rowsOf = (table: string): number => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) return 0;
    if (!counts.has(table)) {
      try {
        counts.set(
          table,
          Number((db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n),
        );
      } catch {
        counts.set(table, 0);
      }
    }
    return counts.get(table)!;
  };
  const rows: PlanRow[] = [];
  try {
    for (const t of db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>)
      rowsOf(t.name);
    for (const [statement, entry] of [...collector.map].sort((a, b) => b[1].count - a[1].count)) {
      if (skip.test(statement)) continue;
      const row: PlanRow = {
        statement,
        ranTimes: entry.count,
        plan: [],
        fullScans: [],
        tempBtrees: [],
        flagged: false,
      };
      try {
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${entry.sample}`).all() as Array<{
          detail: string;
        }>;
        row.plan = plan.map((p) => p.detail);
        for (const detail of row.plan) {
          const scan = /^SCAN (?:TABLE )?(\S+)(?: AS \S+)?(?: USING (?:COVERING )?INDEX \S+)?/.exec(
            detail,
          );
          if (scan && !/^(?:CONSTANT|SUBQUERY|\()/.test(scan[1]!)) {
            const table = scan[1]!;
            const n = rowsOf(table);
            row.fullScans.push({
              table,
              rows: n,
              viaIndex: /USING (?:COVERING )?INDEX/.test(detail),
            });
          }
          if (/USE TEMP B-TREE/.test(detail)) row.tempBtrees.push(detail);
        }
        const big = (table: string) => rowsOf(table) > rowLimit;
        // A temp B-tree matters when a table over the limit feeds the statement.
        row.flagged =
          row.fullScans.some((s) => s.rows > rowLimit) ||
          (row.tempBtrees.length > 0 &&
            [...counts].some(
              ([table]) => big(table) && new RegExp(`\\b${table}\\b`, "i").test(statement),
            ));
      } catch (error) {
        row.error = (error as Error).message.slice(0, 160);
      }
      rows.push(row);
    }
  } finally {
    db.close();
  }
  return {
    databaseRowCounts: Object.fromEntries(counts),
    statementsExplained: rows.length,
    flagged: rows.filter((r) => r.flagged),
    all: rows,
  };
}
