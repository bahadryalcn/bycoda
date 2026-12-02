import { createHash } from "node:crypto";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import { crewSessionRuns } from "../crews/crew-managed-session";
import { sameProjectPath } from "../desktop/project-path";
import { branchCache } from "../git/git-actions";
import { isProjectlessScope, PROJECTLESS_SCOPE } from "../sessions/projectless-scope";
import type { HostStore } from "../store";

/** Branches and crew ownership move without a session change, so rows are rebuilt this often. */
const FEED_SAFETY_MS = 15_000;

export type SessionFeedRow = HostSessionSummary & {
  /** The project folder; `worktreeCwd` is the session's own checkout when it differs. */
  cwd: string;
  projectId: string;
};
export type SessionFeedResult = {
  revision: string;
  unchanged?: true;
  rows?: SessionFeedRow[];
};

/**
 * One cheap revisioned list of every conversation of every project. Rows come from the store's
 * cached summaries, so a quiet poll only compares per-project versions. The revision is a hash
 * of the rows, so an unchanged answer is exact, whatever moved underneath.
 */
export class SessionFeed {
  private built?: { key: string; at: number; revision: string; rows: SessionFeedRow[] };
  private inflight?: Promise<{ revision: string; rows: SessionFeedRow[] }>;
  declare private readonly store: HostStore;
  constructor(store: HostStore) {
    this.store = store;
  }

  private async sourceKey(): Promise<{
    key: string;
    projects: { id: string; cwd: string; name: string }[];
  }> {
    const projects = [...(await this.store.projects()), PROJECTLESS_SCOPE];
    const versions = projects.map(
      (project) => `${project.id}:${this.store.projectVersion(project.id)}`,
    );
    return {
      key: `${this.store.projectRegistryVersion}\0${versions.join(",")}\0${await this.store.db.dataVersion()}`,
      projects,
    };
  }

  private async build(projects: { id: string; cwd: string; name: string }[]) {
    const rows: SessionFeedRow[] = [];
    // Registered duplicates of one folder list their sessions once each under their own id.
    for (const project of projects) {
      const projectless = isProjectlessScope(project.id);
      const [summaries, crews] = await Promise.all([
        this.store.summaries(project.id),
        projectless
          ? Promise.resolve(new Map<string, string>())
          : this.store.readScope(() => crewSessionRuns(this.store, project.id)),
      ]);
      const paths = projectless
        ? []
        : [...new Set(summaries.map((session) => session.cwd ?? project.cwd))];
      const branches = new Map(
        await Promise.all(paths.map(async (cwd) => [cwd, await branchCache.get(cwd)] as const)),
      );
      for (const { providerHistory, ...session } of summaries) {
        const crewRunId = crews.get(session.id);
        rows.push({
          ...session,
          ...(providerHistory?.stages ? { providerHistory } : {}),
          projectId: project.id,
          repo: project.name,
          cwd: project.cwd,
          branch: branches.get(session.cwd ?? project.cwd) || undefined,
          worktreeCwd:
            !projectless && session.cwd && !sameProjectPath(session.cwd, project.cwd)
              ? session.cwd
              : undefined,
          ...(crewRunId ? { crewRunId } : {}),
        });
      }
    }
    rows.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    return {
      rows,
      revision: createHash("sha256").update(JSON.stringify(rows)).digest("base64url"),
    };
  }

  async read(known?: string): Promise<SessionFeedResult> {
    const { key, projects } = await this.sourceKey();
    const now = Date.now();
    let current = this.built;
    if (!current || current.key !== key || now - current.at >= FEED_SAFETY_MS) {
      this.inflight ??= this.build(projects).finally(() => {
        this.inflight = undefined;
      });
      const result = await this.inflight;
      current = { key, at: now, ...result };
      this.built = current;
    }
    return known === current.revision
      ? { revision: current.revision, unchanged: true }
      : { revision: current.revision, rows: current.rows };
  }
}
