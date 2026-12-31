import { createHash, randomUUID } from "node:crypto";
import { type HostSessionSummary } from "../../src/features/connections/model/protocol";
import { snapshotWeight } from "../../src/features/connections/model/snapshotWeight";
import { crewSessionRuns } from "../crews/crew-managed-session";
import { branchCache } from "../git/git-actions";
import { isProjectlessScope, PROJECTLESS_SCOPE } from "../sessions/projectless-scope";
import { withSessionWaits } from "../sessions/session-waits";
import type { SessionRows } from "../../src/shared/model/host-contracts/session-rows";
import type { ServerBindings } from "./bindings";

const NONE_SETTLED: ReadonlySet<string> = new Set();

/** A settled or archived row that nothing keeps in front of the owner. */
const restingRow = (row: HostSessionSummary, settled: ReadonlySet<string>) =>
  (!!row.archived || settled.has(row.id)) &&
  !row.pinned &&
  row.status !== "running" &&
  !row.needsInput &&
  !row.unsentDraft &&
  !row.waiting;

export async function createSessionListRuntime(
  dependencies: Pick<
    ServerBindings,
    "engine" | "desktop" | "tasks" | "pullRequestWatches" | "accountPlatform"
  >,
  publish: (runtime: Awaited<ReturnType<typeof createSessionListRuntime>>) => void,
) {
  publish({
    get sessionListEpoch() {
      return sessionListEpoch;
    },
    get sourceInvalidations() {
      return sourceInvalidations;
    },
    get settleSourceInvalidation() {
      return settleSourceInvalidation;
    },
    get invalidateSessionSource() {
      return invalidateSessionSource;
    },
    get sessionSourceKey() {
      return sessionSourceKey;
    },
    get sessionSourceEpoch() {
      return sessionSourceEpoch;
    },
    get decoratedSummaries() {
      return decoratedSummaries;
    },
    get buildProjectSessionList() {
      return buildProjectSessionList;
    },
    get projectChangeCache() {
      return projectChangeCache;
    },
    get PROJECT_LIST_SAFETY_MS() {
      return PROJECT_LIST_SAFETY_MS;
    },
    get taskChangeEtag() {
      return taskChangeEtag;
    },
    get projectSessionList() {
      return projectSessionList;
    },
    get projectSessionTree() {
      return projectSessionTree;
    },
    get projectSessionRows() {
      return projectSessionRows;
    },
    get projectChangeSnapshot() {
      return projectChangeSnapshot;
    },
    get unsubscribeCrewRuns() {
      return unsubscribeCrewRuns;
    },
  });

  const sessionListEpoch = randomUUID();
  await dependencies.engine.store.db
    .prepare(`CREATE TABLE IF NOT EXISTS session_read_sources (
    session_id TEXT PRIMARY KEY, source_key TEXT NOT NULL, epoch TEXT NOT NULL
  )`)
    .run();
  // Only pending source transitions are held in memory. Persisted epochs prevent
  // an A-B-A owner change from reviving an earlier revision baseline.
  type SourceInvalidation = {
    epoch: string;
    pending: Promise<void>;
    started: boolean;
    previous?: SourceInvalidation;
    run: () => Promise<void>;
  };
  const sourceInvalidations = new Map<string, SourceInvalidation>();
  const settleSourceInvalidation = async (id: string, entry: SourceInvalidation) => {
    try {
      await entry.pending;
    } catch {
      if (!entry.started && entry.previous) {
        await settleSourceInvalidation(id, entry.previous);
        if (!entry.started) entry.pending = entry.run();
        return settleSourceInvalidation(id, entry);
      }
      // A lost acknowledgement is not proof of failure. Reconcile the exact
      // transition token; never issue another update for an uncertain outcome.
      const row = await dependencies.engine.store.db
        .prepare("SELECT epoch FROM session_read_sources WHERE session_id=?")
        .get(id);
      if (!row || row.epoch !== entry.epoch)
        throw new Error("Session read source transition is unresolved; retry reconciliation");
    }
    if (sourceInvalidations.get(id) === entry) sourceInvalidations.delete(id);
  };
  const invalidateSessionSource = (id: string) => {
    const previous = sourceInvalidations.get(id);
    const epoch = randomUUID();
    const entry: SourceInvalidation = {
      epoch,
      started: false,
      previous,
      pending: Promise.resolve(),
      run: async () => {
        entry.started = true;
        await dependencies.engine.store.db.storeScope(async () => {
          await dependencies.engine.store.db
            .prepare(`INSERT INTO session_read_sources (session_id, source_key, epoch)
          VALUES (?, '', ?) ON CONFLICT(session_id) DO UPDATE SET source_key='', epoch=excluded.epoch`)
            .run(id, epoch);
        });
      },
    };
    const pending = (previous ? settleSourceInvalidation(id, previous) : Promise.resolve()).then(
      entry.run,
    );
    entry.pending = pending;
    sourceInvalidations.set(id, entry);
    void pending.then(
      () => {
        if (sourceInvalidations.get(id) === entry) sourceInvalidations.delete(id);
      },
      (error) => {
        console.error("Session read source invalidation failed:", error);
      },
    );
  };
  const sessionSourceKey = async (id: string): Promise<string> => {
    const { store } = dependencies.engine;
    const session = await store.sessionReadMetadata(id);
    if (!session) throw new Error("Session not found on this machine");
    if (session.authorityGeneration !== undefined)
      await store.assertAuthorityRead(id, session.authorityGeneration);
    const identity = JSON.stringify([
      sessionListEpoch,
      "host",
      session.authorityGeneration ?? null,
      session.createdAt ?? null,
    ]);
    // A change poll asks several times per subscribed session; the digest depends on nothing
    // but this identity, so it is hashed once.
    let key = sourceKeys.get(identity);
    if (key === undefined) {
      key = createHash("sha256").update(identity).digest("hex");
      if (sourceKeys.size >= 4096) sourceKeys.delete(sourceKeys.keys().next().value!);
      sourceKeys.set(identity, key);
    }
    return key;
  };
  const sourceKeys = new Map<string, string>();
  const sessionSourceEpoch = async (id: string): Promise<string> => {
    while (sourceInvalidations.has(id))
      await settleSourceInvalidation(id, sourceInvalidations.get(id)!);
    const { store } = dependencies.engine;
    const readKnown = () =>
      store.db
        .prepare("SELECT source_key, epoch FROM session_read_sources WHERE session_id=?")
        .get(id);
    // Ownership and the known epoch share one snapshot and one read admission.
    const { source, stored } = await store.db.readScope(async () => ({
      source: await sessionSourceKey(id),
      stored: await readKnown(),
    }));
    if (sourceInvalidations.has(id)) throw new Error("Session read owner changed; retry");
    if (stored && stored.source_key === source) return String(stored.epoch);

    const epoch = await store.transaction(async () => {
      const known = await readKnown();
      if (known && known.source_key === source) return String(known.epoch);
      await store.db
        .prepare(`INSERT INTO session_read_sources (session_id, source_key, epoch)
        VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET
        source_key=excluded.source_key, epoch=excluded.epoch
        WHERE session_read_sources.source_key <> excluded.source_key`)
        .run(id, source, randomUUID());
      const row = await readKnown();
      if (!row) throw new Error("Session read source is unavailable");
      return String(row.epoch);
    });
    if (source !== (await sessionSourceKey(id)))
      throw new Error("Session read owner changed; retry");
    return epoch;
  };
  // Compared field by field: the decoration inputs are primitives, so an identity check
  // is exact and avoids serializing the same project fields for every row.
  const decoratedSummaries = new WeakMap<
    HostSessionSummary,
    {
      name: string;
      cwd: string;
      branch: string | undefined;
      crewRunId: string | undefined;
      unsentDraft: boolean;
      value: HostSessionSummary;
    }
  >();
  /** Draft presence lives in the account platform, which boots after this runtime. */
  const draftPresence = () => {
    try {
      return dependencies.accountPlatform.drafts;
    } catch {
      return undefined;
    }
  };
  /** Other registered ids of the same folder (legacy path spellings), in a stable order. */
  // Reuse the loaded rows until a project identity write commits.
  const readRegistry = async (version: number) => {
    const rows = await dependencies.engine.store.projects();
    await dependencies.desktop.warmProjectPaths?.(rows.map((row) => row.cwd));
    return { version, rows, byId: new Map(rows.map((row) => [row.id, row])) };
  };
  let registeredProjects: { version: number; promise: ReturnType<typeof readRegistry> } | undefined;
  const loadRegistry = async () => {
    const { store } = dependencies.engine;
    const version = store.projectRegistryVersion;
    // Never wait on an outside read from a held SQL lease or publish uncommitted rows.
    if (store.db.ownsScope || store.db.ownsReadScope) return readRegistry(version);
    if (registeredProjects && registeredProjects.version === version)
      return registeredProjects.promise;
    const entry = { version, promise: readRegistry(version) };
    registeredProjects = entry;
    try {
      return await entry.promise;
    } catch (error) {
      if (registeredProjects === entry) registeredProjects = undefined;
      throw error;
    }
  };
  // Registered ids by folder key. Every project poll asked for its siblings, which compared
  // its path with every registered path (100+ projects: ~10,000 normalizations a round).
  // Rebuilt with the registry, and after the path normalizer's realpath TTL so a retargeted
  // junction still regroups.
  let folders: { rows: unknown; at: number; ids: Map<string, string[]> } | undefined;
  const FOLDER_KEYS_TTL_MS = 5_000;
  const siblingProjectIds = async (
    project: { id: string; cwd: string },
    loaded?: Awaited<ReturnType<typeof readRegistry>>,
  ) => {
    const registry = loaded ?? (await loadRegistry());
    const now = Date.now();
    if (folders?.rows !== registry.rows || now - folders.at >= FOLDER_KEYS_TTL_MS) {
      const ids = new Map<string, string[]>();
      for (const row of registry.rows) {
        const key = dependencies.desktop.pathKey(row.cwd);
        const group = ids.get(key);
        if (group) group.push(row.id);
        else ids.set(key, [row.id]);
      }
      folders = { rows: registry.rows, at: now, ids };
    }
    return (folders.ids.get(dependencies.desktop.pathKey(project.cwd)) ?? [])
      .filter((id) => id !== project.id)
      .sort();
  };
  const buildProjectSessionList = async (
    project: { id: string; name: string; cwd: string },
    etagPrefix: string,
    pullRequests: ReturnType<ServerBindings["pullRequestWatches"]["sessionPullRequests"]>,
    siblingIds?: string[],
    draftIds?: ReadonlySet<string>,
  ) => {
    const projectId = project.id;
    const { store } = dependencies.engine;
    const reportedDrafts =
      draftIds ?? (await draftPresence()?.draftSessionIds()) ?? new Set<string>();
    // The Host directory lists one entry per folder, so sessions stored under a
    // legacy duplicate id of the same folder stay visible through the listed id.
    // Pure reads: they run on read connections beside the writer, so a rebuild never waits
    // behind (or holds up) the writer queue; the summaries cache serves most without SQL.
    const readFolder = async () => {
      const ids = [projectId, ...(siblingIds ?? (await siblingProjectIds(project)))];
      const [summaries, crews] = await Promise.all([
        Promise.all(ids.map((id) => store.summaries(id))),
        // A committed crew run change evicts the cached list before the project stream reloads.
        store.readScope(() => crewSessionRuns(store, projectId)),
      ]);
      return { folderSessions: summaries.flat(), crews };
    };
    const { folderSessions, crews } = await readFolder();
    const summaries = [...folderSessions].sort(
      (a, b) =>
        (b.lastActivityAt ?? b.updatedAt) - (a.lastActivityAt ?? a.updatedAt) ||
        b.updatedAt - a.updatedAt,
    );
    // Scratch folders are not checkouts: no branch read and no worktree identity.
    const projectless = isProjectlessScope(projectId);
    const paths = projectless
      ? []
      : [...new Set(summaries.map((session) => session.cwd ?? project.cwd))];
    const [branchEntries] = await Promise.all([
      Promise.all(paths.map(async (cwd) => [cwd, await branchCache.get(cwd)] as const)),
      dependencies.desktop.warmProjectPaths?.(paths.filter((path) => path !== project.cwd)),
    ]);
    const branches = new Map(branchEntries);
    const marked: string[] = [];
    const decorated = summaries.map((session) => {
      const crewRunId = crews.get(session.id);
      const branch = branches.get(session.cwd ?? project.cwd);
      const unsentDraft = !!session.unsentDraft || reportedDrafts.has(session.id);
      if (unsentDraft) marked.push(session.id);
      const cached = decoratedSummaries.get(session);
      if (
        cached &&
        cached.name === project.name &&
        cached.cwd === project.cwd &&
        cached.branch === branch &&
        cached.crewRunId === crewRunId &&
        cached.unsentDraft === unsentDraft
      )
        return cached.value;
      const value = {
        ...session,
        repo: project.name,
        branch: branch || undefined,
        // Compare normalized paths: one folder can be spelled several ways.
        worktreeCwd:
          !projectless && session.cwd && !dependencies.desktop.samePath(session.cwd, project.cwd)
            ? session.cwd
            : undefined,
        ...(crewRunId ? { crewRunId } : {}),
        ...(unsentDraft ? { unsentDraft: true } : {}),
      };
      decoratedSummaries.set(session, {
        name: project.name,
        cwd: project.cwd,
        branch,
        crewRunId,
        unsentDraft,
        value,
      });
      return value;
    });
    const list = withSessionWaits(decorated, pullRequests);
    const branchKey = JSON.stringify(paths.map((cwd) => [cwd, branches.get(cwd)]));
    return {
      list,
      // A process epoch prevents version reuse after restart; each input revision
      // already participates in the key. Do not serialize a full history to hash it.
      etag: createHash("sha256")
        .update(sessionListEpoch)
        .update(etagPrefix)
        .update("\0")
        .update(branchKey)
        .update("\0")
        .update(JSON.stringify([...crews]))
        .update("\0")
        .update(JSON.stringify(marked))
        .digest("base64url"),
      bytes: snapshotWeight(list),
      paths,
      branchKey,
    };
  };
  type ProjectListResult = { etag: string; list: HostSessionSummary[]; bytes: number };
  const projectChangeCache = new Map<
    string,
    {
      key: string;
      refreshed: number;
      draftVersion: number;
      paths: string[];
      bytes: number;
      promise: Promise<ProjectListResult>;
    }
  >();
  const unsubscribeCrewRuns = dependencies.engine.store.db.subscribeMutationTopics((topics) => {
    if (topics.has("crewRuns")) projectChangeCache.clear();
  });
  /** A rebuild is only needed when an input moved; the safety TTL bounds what no
   * signal reports (an unwatched checkout switching branch). */
  const PROJECT_LIST_SAFETY_MS = 30_000;
  const taskChangeEtag = async () => await dependencies.tasks.changeEtag();
  const allProjectSessions = async (id: string): Promise<ProjectListResult> => {
    const projectId = dependencies.engine.store.currentProjectId(id);
    const now = Date.now();
    // The row comes from the registry rows loaded once per registry version, not a scope
    // per poll; an id missing there falls back to the store, which rejects it.
    const projectless = isProjectlessScope(projectId);
    const store = dependencies.engine.store;
    const registry = projectless ? undefined : await loadRegistry();
    const project = projectless
      ? PROJECTLESS_SCOPE
      : (registry?.byId.get(projectId) ?? (await store.project(projectId)));
    const currentProject = async () => {
      if (projectless || registry?.version === store.projectRegistryVersion) return;
      // The version changed while the list was being built. A different project
      // might have changed, so revalidate this identity before returning it.
      const stored = await store.project(projectId);
      if (stored.cwd !== project.cwd || stored.name !== project.name) {
        // The cached rows are what disagrees; reload them on the next poll.
        if (registeredProjects?.version === registry?.version) registeredProjects = undefined;
        throw new Error("Project changed while reading its sessions.");
      }
    };
    const cached = projectChangeCache.get(projectId);
    const paths = cached?.paths ?? [];
    // Reuse the lightweight branch TTL/singleflight even when this checkout
    // is not watched. Caching a full list must not extend branch staleness
    // from the branch cache's 4s contract to the 30s safety fallback.
    const branches = await Promise.all(paths.map(async (cwd) => await branchCache.get(cwd)));
    // Pull request links and watches live outside the session rows: they key the cached list too.
    const pullRequests = dependencies.pullRequestWatches.sessionPullRequests(projectId);
    // Reuse the registered folder list until its version changes. Every store call
    // shares the database queue with approvals and authorization.
    const siblingIds = projectless ? [] : await siblingProjectIds(project, registry);
    const prefix = [
      dependencies.engine.store.projectVersion(projectId),
      siblingIds.map((id) => `${id}:${dependencies.engine.store.projectVersion(id)}`).join(","),
      project.cwd,
      project.name,
      JSON.stringify([...pullRequests]),
    ].join("\0");
    // Watched Git revisions are scoped to the actual rows/paths of this project, not
    // global activity on the machine.
    const key = `${prefix}\0${JSON.stringify(paths.map((cwd, index) => [cwd, branches[index]]))}`;
    const current = projectChangeCache.get(projectId);
    const drafts = draftPresence();
    const draftVersion = drafts?.version() ?? 0;
    let draftIds: ReadonlySet<string> | undefined;
    if (current && current.key === key && now - current.refreshed < PROJECT_LIST_SAFETY_MS) {
      // A hit makes the entry the newest, so the byte budget and count cap evict
      // the least recently used project, not the one polled on every request.
      projectChangeCache.delete(projectId);
      projectChangeCache.set(projectId, current);
      const result = await current.promise;
      if (current.draftVersion === draftVersion) {
        await currentProject();
        return result;
      }
      // A report is global, but only rows whose visible marker changes need a rebuild.
      if (result.list.length) draftIds = await drafts?.draftSessionIds();
      await currentProject();
      if (current !== projectChangeCache.get(projectId)) return allProjectSessions(projectId);
      if (!result.list.some((row) => !!row.unsentDraft !== !!draftIds?.has(row.id))) {
        current.draftVersion = draftVersion;
        return result;
      }
    }
    const promise = buildProjectSessionList(project, prefix, pullRequests, siblingIds, draftIds);
    const entry = { key, draftVersion, refreshed: now, paths, bytes: 0, promise };
    // Map.set on an existing key keeps its old position; delete first so a rebuilt
    // project is also the newest entry.
    projectChangeCache.delete(projectId);
    projectChangeCache.set(projectId, entry);
    void promise.then(
      ({ bytes, paths, branchKey }) => {
        if (projectChangeCache.get(projectId) !== entry) return;
        entry.paths = paths;
        entry.key = `${prefix}\0${branchKey}`;
        entry.bytes = bytes;
        let total = 0;
        for (const value of projectChangeCache.values()) total += value.bytes;
        while (total > 16 * 1024 * 1024) {
          const first = projectChangeCache.keys().next().value;
          if (first === undefined) break;
          total -= projectChangeCache.get(first)!.bytes;
          projectChangeCache.delete(first);
        }
      },
      () => {
        // A failed read is never cached as an empty project.
        if (projectChangeCache.get(projectId) === entry) projectChangeCache.delete(projectId);
      },
    );
    // The byte budget above bounds memory; the count only has to cover every project a
    // phone polls, or each poll evicts the next group's lists and rebuilds all of them.
    while (projectChangeCache.size > 512)
      projectChangeCache.delete(projectChangeCache.keys().next().value!);
    const result = await promise;
    await currentProject();
    return result;
  };
  // Row identities are immutable. A new snapshot, even one with a repeated revision
  // after an ownership change, must invalidate its parent's child list.
  const rowVersions = new WeakMap<HostSessionSummary, number>();
  let nextRowVersion = 0;
  const rowVersion = (row: HostSessionSummary) => {
    let version = rowVersions.get(row);
    if (version === undefined) {
      version = ++nextRowVersion;
      rowVersions.set(row, version);
    }
    return version;
  };
  const projectSessionList = async (projectId: string, parentSessionId?: string) => {
    const result = await allProjectSessions(projectId);
    // Every change poll reads each subscribed project; an unchanged cached list keeps its
    // filtered rows and etag instead of filtering and hashing them again.
    let byParent = filteredLists.get(result);
    if (!byParent) filteredLists.set(result, (byParent = new Map()));
    let filtered = byParent.get(parentSessionId);
    if (!filtered) {
      const list = result.list.filter((row) =>
        parentSessionId === undefined
          ? !row.delegationParent
          : row.delegationParent?.parentSessionId === parentSessionId,
      );
      filtered = {
        list,
        etag: createHash("sha256")
          .update(parentSessionId === undefined ? result.etag : sessionListEpoch)
          .update("\0")
          .update(
            parentSessionId === undefined
              ? "null"
              : JSON.stringify([projectId, parentSessionId, list.map(rowVersion)]),
          )
          .digest("base64url"),
      };
      if (byParent.size >= 64) byParent.clear();
      byParent.set(parentSessionId, filtered);
    }
    // A fresh array per caller, so none can reorder what the next one reads.
    return { ...result, list: filtered.list.slice(), etag: filtered.etag };
  };
  /** Every row of a project, delegated children included. */
  const projectSessionTree = async (projectId: string) =>
    (await allProjectSessions(projectId)).list;
  const filteredLists = new WeakMap<
    object,
    Map<string | undefined, { list: HostSessionSummary[]; etag: string }>
  >();
  /** The settled ids, or none while the account platform boots or its file cannot be read. */
  const settledSessionIds = async (): Promise<ReadonlySet<string>> => {
    try {
      return (await dependencies.accountPlatform.lifecycleStore.states()).settled;
    } catch {
      return NONE_SETTLED;
    }
  };
  /**
   * One half of `projectSessionList`. Each half's etag covers only its own rows, so a running
   * session never makes a client read the settled ones again.
   */
  const projectSessionRows = async (projectId: string, rows: SessionRows) => {
    const settled = await settledSessionIds();
    const result = await allProjectSessions(projectId);
    let halves = splitLists.get(result);
    if (halves?.settled !== settled) {
      const half = (name: SessionRows) => {
        const list = result.list.filter(
          (row) => !row.delegationParent && restingRow(row, settled) === (name === "settled"),
        );
        const etag = createHash("sha256")
          .update(sessionListEpoch)
          .update("\0")
          .update(JSON.stringify([projectId, name, list.map(rowVersion)]))
          .digest("base64url");
        return { list, etag };
      };
      halves = { settled, rows: { active: half("active"), settled: half("settled") } };
      splitLists.set(result, halves);
    }
    const { list, etag } = halves!.rows[rows];
    return { list: list.slice(), etag };
  };
  const splitLists = new WeakMap<
    object,
    {
      settled: ReadonlySet<string>;
      rows: Record<SessionRows, { list: HostSessionSummary[]; etag: string }>;
    }
  >();
  const projectChangeSnapshot = async (projectId: string, rows?: SessionRows) => {
    const { list, etag } = await (rows
      ? projectSessionRows(projectId, rows)
      : projectSessionList(projectId));
    return { etag, sessions: list };
  };
  return {
    sessionListEpoch,
    sourceInvalidations,
    settleSourceInvalidation,
    invalidateSessionSource,
    sessionSourceKey,
    sessionSourceEpoch,
    decoratedSummaries,
    buildProjectSessionList,
    projectChangeCache,
    PROJECT_LIST_SAFETY_MS,
    taskChangeEtag,
    projectSessionList,
    projectSessionTree,
    projectSessionRows,
    projectChangeSnapshot,
    unsubscribeCrewRuns,
  };
}
