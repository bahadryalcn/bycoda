import { createHash } from "node:crypto";
import type {
  HostAutomation,
  HostAutomationEvent,
} from "../../src/features/automations/model/hostAutomations";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type { HostStore } from "../store";
import { automationBranch, automationWorkedAt } from "./event-origin";
import type { AutomationTransitionEvent } from "./event-outbox";

const POLL_MS = 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
/** Re-read span for items GitHub lists late or a skewed clock; repeats are dropped by event id. */
const OVERLAP_MS = 10 * 60_000;
const PAGE = 100;

type Source = "pr" | "issue";
const SOURCES: Partial<Record<HostAutomationEvent, Source>> = {
  "github.pull_request_opened": "pr",
  "github.draft_opened": "pr",
  "github.issue_opened": "issue",
};

type Item = {
  number: number;
  title: string;
  url: string;
  createdAt: number;
  draft: boolean;
  author: string;
  /** The head branch of a pull request in this repository; a fork's names nothing here. */
  branch?: string;
};

function parseItems(text: string): Item[] {
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error("GitHub returned an unreadable list.");
  return rows.flatMap((row: unknown) => {
    const value = (row ?? {}) as Record<string, unknown>;
    const createdAt = Date.parse(String(value.createdAt));
    if (
      !Number.isSafeInteger(value.number) ||
      typeof value.url !== "string" ||
      !Number.isFinite(createdAt)
    )
      return [];
    return [
      {
        number: Number(value.number),
        title: truncateGraphemes(String(value.title ?? ""), 300),
        url: truncateGraphemes(value.url, 300),
        createdAt,
        draft: value.isDraft === true,
        author: String((value.author as { login?: unknown } | null | undefined)?.login ?? ""),
        ...(typeof value.headRefName === "string" && value.isCrossRepository !== true
          ? { branch: value.headRefName }
          : {}),
      },
    ];
  });
}

/**
 * Reads the pull requests and issues a project's enabled event automations wait for, with this
 * computer's `gh`. Its place is saved per project, so a restart neither misses nor repeats one.
 */
export class GithubAutomationEvents {
  private readonly next = new Map<string, { at: number; failures: number }>();
  private prepared?: Promise<void>;
  private cursorsEmpty = false;
  private viewer?: string;
  constructor(
    private readonly store: HostStore,
    /** Carries the external-command deadline. */
    private readonly gh: (cwd: string, args: string[]) => Promise<string>,
    private readonly record: (
      event: AutomationTransitionEvent,
      formerIds: readonly string[],
    ) => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  private prepare(): Promise<void> {
    this.prepared ??= this.store.db
      .exec(
        `CREATE TABLE IF NOT EXISTS automation_github_cursors (project_id TEXT NOT NULL,
          source TEXT NOT NULL, started_at INTEGER NOT NULL, read_at INTEGER NOT NULL,
          PRIMARY KEY(project_id,source));
          CREATE TABLE IF NOT EXISTS automation_github_openings (
            item_id TEXT PRIMARY KEY, kind TEXT NOT NULL, opened_at INTEGER NOT NULL);
          CREATE INDEX IF NOT EXISTS automation_github_openings_time ON automation_github_openings(opened_at)`,
      )
      .catch((error) => {
        this.prepared = undefined;
        throw error;
      });
    return this.prepared;
  }

  async poll(automations: readonly HostAutomation[]): Promise<void> {
    const wanted = new Map<string, { projectId: string; source: Source }>();
    for (const { enabled, projectId, trigger } of automations) {
      const source = trigger?.kind === "event" ? SOURCES[trigger.event] : undefined;
      if (enabled && projectId && source)
        wanted.set(`${projectId}:${source}`, { projectId, source });
    }
    if (wanted.size === 0 && this.cursorsEmpty) return;
    await this.prepare();
    if (wanted.size === 0) {
      const anyCursor = await this.store.db.readScope(() =>
        this.store.db.prepare("SELECT 1 FROM automation_github_cursors LIMIT 1").get(),
      );
      if (!anyCursor) {
        this.cursorsEmpty = true;
        return;
      }
    } else {
      this.cursorsEmpty = false;
    }
    // A source nobody waits for starts over, so pausing never builds up a backlog.
    const cursors = await this.store.db
      .prepare("SELECT project_id,source FROM automation_github_cursors")
      .all();
    for (const row of cursors)
      if (!wanted.has(`${row.project_id}:${row.source}`))
        await this.store.db
          .prepare("DELETE FROM automation_github_cursors WHERE project_id=? AND source=?")
          .run(row.project_id, row.source);
    if (wanted.size === 0) this.cursorsEmpty = true;
    for (const [key, target] of wanted) {
      const state = this.next.get(key);
      const now = this.now();
      if (state && now < state.at) continue;
      try {
        await this.read(target.projectId, target.source, now);
        this.next.set(key, { at: now + POLL_MS, failures: 0 });
      } catch (error) {
        const failures = (state?.failures ?? 0) + 1;
        this.next.set(key, {
          at: now + Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** failures),
          failures,
        });
        console.error(
          "Could not read GitHub for an automation:",
          truncateGraphemes(error instanceof Error ? error.message : String(error), 300),
        );
      }
    }
  }

  /**
   * Whether an automation's or steward's work opened it. Agents share the owner's GitHub account
   * and choose their own branch names, so this account's item also counts as theirs when one of
   * them was working at that time: the owner's own may be missed then, but nothing can loop.
   */
  private async fromAutomation(cwd: string, item: Item): Promise<boolean> {
    if (item.branch && (await automationBranch(this.store, item.branch))) return true;
    if (!(await automationWorkedAt(this.store, item.createdAt))) return false;
    // The sign-in of another GitHub server is not read, so its items stay undecided.
    if (!item.url.startsWith("https://github.com/")) return true;
    this.viewer ??= (await this.gh(cwd, ["api", "user", "--jq", ".login"])).trim();
    if (!this.viewer) throw new Error("GitHub did not name the signed-in account.");
    return !item.author || item.author.toLowerCase() === this.viewer.toLowerCase();
  }

  private async read(projectId: string, source: Source, now: number): Promise<void> {
    const cursor = await this.store.db
      .prepare(
        "SELECT started_at,read_at FROM automation_github_cursors WHERE project_id=? AND source=?",
      )
      .get(projectId, source);
    if (cursor) {
      const { cwd } = await this.store.project(projectId);
      const since = Math.max(Number(cursor.started_at), Number(cursor.read_at) - OVERLAP_MS);
      // gh list paginates newest first. Widen the window through timestamp ties
      // before recording anything or advancing the durable cursor.
      let items: Item[];
      for (let limit = PAGE; ; limit *= 2) {
        items = parseItems(
          await this.gh(cwd, [
            source,
            "list",
            "--state",
            "open",
            "--limit",
            String(limit),
            "--json",
            `number,title,url,createdAt,author${source === "pr" ? ",isDraft,headRefName,isCrossRepository" : ""}`,
          ]),
        );
        if (items.length < limit || items.some((item) => item.createdAt < since)) break;
      }
      const projects = [
        projectId,
        ...this.store.mergedProjects(projectId).map((project) => project.id),
      ];
      const hasHistory =
        source === "pr" &&
        (await this.store.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_events'")
          .get());
      for (const item of items) {
        if (item.createdAt < since || (await this.fromAutomation(cwd, item))) continue;
        let kind: HostAutomationEvent =
          source === "issue"
            ? "github.issue_opened"
            : item.draft
              ? "github.draft_opened"
              : "github.pull_request_opened";
        const keys = projects.map((project) =>
          createHash("sha256").update(`${project}\0${item.url}`).digest("hex"),
        );
        if (source === "pr") {
          const known = await this.store.db
            .prepare(
              "SELECT kind FROM automation_github_openings WHERE item_id IN (SELECT value FROM json_each(?)) LIMIT 1",
            )
            .get(JSON.stringify(keys));
          const legacy =
            !known && hasHistory
              ? await this.store.db
                  .prepare(
                    "SELECT kind FROM automation_events WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY rowid LIMIT 1",
                  )
                  .get(
                    JSON.stringify(
                      keys.flatMap((key) => [
                        `github.draft_opened:${key}`,
                        `github.pull_request_opened:${key}`,
                      ]),
                    ),
                  )
              : undefined;
          const original = known?.kind ?? legacy?.kind;
          if (original === "github.draft_opened" || original === "github.pull_request_opened")
            kind = original;
          if (!known) {
            // Concurrent polls must both use the first committed classification.
            const opening = await this.store.db
              .prepare(`INSERT INTO automation_github_openings VALUES (?,?,?)
                ON CONFLICT(item_id) DO UPDATE SET kind=kind RETURNING kind`)
              .get(keys[0], kind, item.createdAt);
            if (
              opening?.kind !== "github.draft_opened" &&
              opening?.kind !== "github.pull_request_opened"
            )
              throw new Error("Could not read the pull request opening.");
            kind = opening.kind;
          }
        }
        await this.record(
          {
            id: `${kind}:${keys[0]}`,
            kind,
            projectId,
            at: item.createdAt,
            data: { number: item.number, title: item.title, url: item.url },
          },
          keys.slice(1).map((key) => `${kind}:${key}`),
        );
      }
    }
    await this.store.db
      .prepare(
        `INSERT INTO automation_github_cursors VALUES (?,?,?,?)
          ON CONFLICT(project_id,source) DO UPDATE SET read_at=excluded.read_at`,
      )
      .run(projectId, source, now, now);
    // No configured missed-run grace exceeds 30 days.
    if (source === "pr")
      await this.store.db
        .prepare("DELETE FROM automation_github_openings WHERE opened_at < ?")
        .run(now - 43_200 * 60_000);
  }
}
