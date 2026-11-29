import { dedicatedWorktreeVerifier } from "./headless-worktree";
import { parseSessionLayout } from "../sessions/session-layout";
import {
  MAX_DIRECTORY_LOGO_LENGTH,
  parseProjectAppearance,
  projectIdentityColor,
} from "../../src/features/connections/model/projectAppearance";
import type {
  DesktopConcealedGroups,
  DesktopProjectDirectory,
  HostProject,
  HostProjectDirectory,
} from "../../src/features/connections/model/protocol";
import { canonicalHostPath, hostProjectId } from "../../src/features/sync/model/syncProjectId";
import { AwakeClock } from "../../src/shared/lib/time/awakeClock";
import {
  DesktopGroupLock,
  NO_GROUP_ACCESS,
  type GroupAccess,
} from "../group-lock/desktop-group-lock";

/** Past this without a heartbeat, the desktop app is gone (closed or crashed). */
export const DESKTOP_BEAT_STALE_MS = 20_000;
/**
 * A desktop silent this long no longer blocks a clean, non-forced worktree removal on an
 * unattended Host (it may only be reconnecting before that). See `withRemovalLease`.
 */
export const DESKTOP_UNATTENDED_GRACE_MS = 2 * 60_000;
/** Attended removal requires every desktop grant to confirm it checked open editors. */
export const REQUIRE_DESKTOP_EDITOR_CHECK = true;
const EDITORS_REFUSED =
  "Save or close unsaved files under this worktree in the desktop before removing it.";
const DESKTOP_UPDATE_REQUIRED = "Update the desktop app to remove worktrees from this Host.";

/** What one desktop answered to a removal-lease request. */
type RemovalLeaseResult = { granted: boolean; checks: string[]; reason?: string };

function directoryPathKey(path: string): string {
  const key = canonicalHostPath(path);
  return key.startsWith("//") ? key.toLowerCase() : key;
}

/** Invalid privacy metadata cannot make previously protected folders visible. */
export function parseDesktopProjectDirectory(input: unknown): DesktopProjectDirectory | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const value = input as Record<string, unknown>;
  if (
    value.version !== 1 ||
    !Array.isArray(value.projects) ||
    !Array.isArray(value.groups) ||
    !Array.isArray(value.excludedPaths) ||
    !Array.isArray(value.excludedGroupIds)
  )
    return;
  const text = (value: unknown, max: number): value is string =>
    typeof value === "string" && !!value.trim() && value.length <= max && !value.includes("\0");
  if (
    value.projects.length > 10000 ||
    value.groups.length > 10000 ||
    value.excludedPaths.length > 10000 ||
    value.excludedGroupIds.length > 10000
  )
    return;
  if (
    !value.excludedPaths.every((path) => text(path, 4096)) ||
    !value.excludedGroupIds.every((id) => text(id, 200))
  )
    return;
  const groups: DesktopProjectDirectory["groups"] = [];
  let logoBudget = MAX_DIRECTORY_LOGO_LENGTH;
  const readAppearance = (input: unknown) => {
    const appearance = parseProjectAppearance(input);
    if (appearance?.logo) {
      if (appearance.logo.length > logoBudget) delete appearance.logo;
      else logoBudget -= appearance.logo.length;
    }
    return appearance;
  };
  const ids = new Set<string>();
  for (const raw of value.groups) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const group = raw as Record<string, unknown>;
    if (!text(group.id, 200) || !text(group.name, 1000) || ids.has(group.id)) return;
    ids.add(group.id);
    const color = projectIdentityColor(group.color);
    const appearance = readAppearance(group.appearance);
    groups.push({
      id: group.id,
      name: group.name,
      ...(color ? { color } : {}),
      ...(appearance ? { appearance } : {}),
      ...(typeof group.collapsed === "boolean" ? { collapsed: group.collapsed } : {}),
    });
  }
  const projects: DesktopProjectDirectory["projects"] = [];
  for (const raw of value.projects) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const project = raw as Record<string, unknown>;
    if (
      !text(project.cwd, 4096) ||
      !text(project.name, 1000) ||
      project.cwd.startsWith("remote://")
    )
      return;
    if (project.groupId !== undefined && (!text(project.groupId, 200) || !ids.has(project.groupId)))
      return;
    if (project.pinned !== undefined && typeof project.pinned !== "boolean") return;
    const sessionLayout = parseSessionLayout(project.sessionLayout);
    const appearance = readAppearance(project.appearance);
    projects.push({
      cwd: project.cwd,
      name: project.name,
      ...(typeof project.groupId === "string" ? { groupId: project.groupId } : {}),
      ...(sessionLayout ? { sessionLayout } : {}),
      ...(appearance ? { appearance } : {}),
      ...(project.pinned === true ? { pinned: true } : {}),
    });
  }
  const concealed = parseConcealedGroups(value.concealed);
  return {
    version: 1,
    groups,
    projects,
    excludedPaths: value.excludedPaths,
    excludedGroupIds: value.excludedGroupIds,
    ...(concealed ? { concealed } : {}),
  };
}

/** Malformed concealed data is dropped whole: nothing is revealed from a doubtful snapshot. */
function parseConcealedGroups(input: unknown): DesktopConcealedGroups | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const raw = input as { locked?: unknown; hidden?: unknown };
  if (!Array.isArray(raw.locked) || !Array.isArray(raw.hidden)) return;
  if (raw.locked.length > 10000 || raw.hidden.length > 10000) return;
  const parents = new Map<string, string>();
  const groups: unknown[] = [];
  const projects: unknown[] = [];
  for (const entry of raw.locked) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
    const { parentId, projects: rows, ...group } = entry as Record<string, unknown>;
    if (!Array.isArray(rows) || typeof group.id !== "string") return;
    if (typeof parentId === "string" && parentId.length <= 200) parents.set(group.id, parentId);
    groups.push(group);
    for (const row of rows)
      projects.push(row && typeof row === "object" ? { ...row, groupId: group.id } : row);
  }
  // The same validation as the visible directory: ids, paths, appearance and budgets.
  const parsed = parseDesktopProjectDirectory({
    version: 1,
    projects,
    groups,
    excludedPaths: [],
    excludedGroupIds: [],
  });
  if (!parsed) return;
  const hidden: DesktopConcealedGroups["hidden"] = [];
  for (const entry of raw.hidden) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
    const group = entry as Record<string, unknown>;
    if (
      typeof group.id !== "string" ||
      !group.id.trim() ||
      group.id.length > 200 ||
      typeof group.name !== "string" ||
      !group.name.trim() ||
      group.name.length > 1000
    )
      return;
    const color = projectIdentityColor(group.color);
    hidden.push({ id: group.id, name: group.name, ...(color ? { color } : {}) });
  }
  return {
    locked: parsed.groups.map((group) => ({
      ...group,
      ...(parents.has(group.id) ? { parentId: parents.get(group.id)! } : {}),
      projects: parsed.projects.filter((project) => project.groupId === group.id),
    })),
    hidden,
  };
}

/**
 * What the desktop windows on this machine report to the Host: liveness, their project
 * directory, group-lock requests and worktree removal leases. The desktop calls in
 * (`sessions.desktopLive`); the host can't reach it otherwise.
 */
export class DesktopLive {
  private removalPages = new Map<string, string | undefined>();
  get headlessRemovalConfigured(): boolean {
    return !!this.verifyHeadless && !this.removalPages.size;
  }
  private removalJobs = new Map<
    string,
    {
      id: string;
      clientId: string;
      pageToken?: string;
      path?: string;
      until: number;
      reply?: (result: RemovalLeaseResult) => void;
    }
  >();

  removalLeaseBeat(input: Record<string, unknown>) {
    const clientId = input.clientId;
    const now = Date.now();
    const replies = Array.isArray(input.removalLeaseReplies)
      ? input.removalLeaseReplies
          .slice(0, 100)
          .filter((entry) => typeof entry?.id === "string" && entry.id.length <= 36)
      : [];
    const acked = replies
      .map((entry) => entry.id as string)
      .filter(
        (id) =>
          this.removalJobs.has(JSON.stringify([id, clientId])) ||
          ![...this.removalJobs.values()].some((job) => job.id === id),
      );
    const jobs: { id: string; clientId: string; path?: string }[] = [];
    for (const [key, job] of this.removalJobs) {
      const { id } = job;
      if (job.until <= now) {
        this.removalJobs.delete(key);
        continue;
      }
      if (job.clientId !== clientId || (job.path && job.pageToken !== input.pageToken)) continue;
      const result = replies.find((entry) => entry.id === id && entry.release === !job.path);
      if (result) {
        job.reply?.({
          granted: result.granted === true,
          // Extra fields are optional: an older desktop sends neither.
          checks: Array.isArray(result.checks)
            ? result.checks.filter((check: unknown): check is string => typeof check === "string")
            : [],
          ...(typeof result.reason === "string" ? { reason: result.reason.slice(0, 40) } : {}),
        });
        if (!job.path) this.removalJobs.delete(key);
      } else if (!job.path || job.reply) {
        jobs.push({ id, clientId: job.clientId, path: job.path });
      }
    }
    return { jobs, acked };
  }

  async withRemovalLease<T>(
    id: string,
    path: string,
    run: (assertLease: () => void) => Promise<T>,
    project?: () => Promise<string>,
    options?: { unattended?: boolean },
  ): Promise<T> {
    const clients = [...this.removalPages.keys()];
    const pages = new Map(clients.map((client) => [client, this.removalPages.get(client)]));
    const unavailable =
      "Cannot verify native terminal usage. Reconnect the execution Host desktop and retry.";
    if (!clients.length && this.verifyHeadless && project) {
      await this.verifyHeadless(path, await project());
      const assertDedicated = () => {
        if (this.removalPages.size) throw new Error(unavailable);
      };
      assertDedicated();
      return run(assertDedicated);
    }
    // Unattended Host: no desktop is alive and none was seen within
    // the grace period, so nobody can hold native terminals here. Only a caller that proved a
    // non-forced, clean removal opts in; Git's own non-forced refusal stays the backstop. A
    // desktop that appears during the removal revokes it through the assert callback.
    if (options?.unattended && this.noDesktopWithinGrace(clients)) {
      const assertUnattended = () => {
        if ([...this.removalPages.keys()].some((client) => this.clientAlive(client)))
          throw new Error(unavailable);
      };
      assertUnattended();
      return run(assertUnattended);
    }
    if (!clients.length || clients.some((client) => !this.clientAlive(client)))
      throw new Error(unavailable);
    if (clients.includes("legacy")) throw new Error(unavailable);
    const startedAt = performance.now();
    const until = Date.now() + 15_000;
    try {
      const results = await Promise.all(
        clients.map(
          (clientId) =>
            new Promise<RemovalLeaseResult>((resolve) => {
              const key = JSON.stringify([id, clientId]);
              const pageToken = pages.get(clientId);
              const timeout = setTimeout(() => resolve({ granted: false, checks: [] }), 15_000);
              const job = {
                id,
                clientId,
                pageToken,
                path,
                until,
                reply: (result: RemovalLeaseResult) => {
                  clearTimeout(timeout);
                  this.removalJobs.set(key, { id, clientId, pageToken, path, until });
                  resolve(result);
                },
              };
              this.removalJobs.set(key, job);
            }),
        ),
      );
      if (performance.now() - startedAt >= 15_000) throw new Error(unavailable);
      if (results.some((result) => !result.granted && result.reason === "editors"))
        throw new Error(EDITORS_REFUSED);
      if (!results.every((result) => result.granted)) throw new Error(unavailable);
      if (this.requireEditorChecks && !results.every((result) => result.checks.includes("editors")))
        throw new Error(DESKTOP_UPDATE_REQUIRED);
      const assertLease = () => {
        // Leave 150 seconds for a started mutation to finish within the native TTL.
        if (
          performance.now() - startedAt >= 450_000 ||
          clients.some(
            (client) =>
              !this.clientAlive(client) || pages.get(client) !== this.removalPages.get(client),
          ) ||
          this.removalPages.size !== clients.length
        )
          throw new Error(unavailable);
      };
      assertLease();
      return await run(assertLease);
    } finally {
      for (const clientId of clients)
        this.removalJobs.set(JSON.stringify([id, clientId]), {
          id,
          clientId,
          until: Date.now() + 600_000,
        });
    }
  }

  private clients = new Map<string, number>();
  /** A desktop connected before a Host restart reconnects within seconds: the grace runs from start too. */
  private startedAwake: number;
  /** Last beat per desktop client; unlike `clients` it survives stale expiry, for the unattended grace. */
  private removalSeen = new Map<string, number>();
  private noDesktopWithinGrace(clients: readonly string[]): boolean {
    return (
      this.awake() - this.startedAwake > DESKTOP_UNATTENDED_GRACE_MS &&
      clients.every(
        (client) =>
          !this.clientAlive(client) &&
          this.awake() - (this.removalSeen.get(client) ?? Number.NEGATIVE_INFINITY) >
            DESKTOP_UNATTENDED_GRACE_MS,
      )
    );
  }
  private directories = new Map<
    string,
    { at: number; value?: DesktopProjectDirectory; revision?: string }
  >();

  /** A window's project directory projection changed or its window stopped answering. */
  onDirectoryChange?: () => void;
  onRemovalHeartbeat?: () => void;
  /** Remote unlock requests for the desktop renderer, and the grants phones earned. */
  readonly groupLock: DesktopGroupLock;
  /**
   * Window liveness (heartbeats, directory snapshots) is measured on this clock, which skips
   * the time the Host machine slept: after waking, no window is stale just because the whole
   * machine was suspended, and a window that really went quiet still expires one window
   * length after.
   */
  private readonly clock: AwakeClock;
  declare private readonly now: () => number;
  declare private readonly watchSuspension: boolean;
  /**
   * `watchSuspension` starts the clock's own sampling with the first heartbeat. It defaults on only
   * for the real wall clock: a test clock is moved by hand and would read as one long sleep.
   */
  declare private readonly verifyHeadless: ReturnType<typeof dedicatedWorktreeVerifier>;
  declare private readonly requireEditorChecks: boolean;

  constructor(
    now: () => number = Date.now,
    watchSuspension: boolean = now === Date.now,
    verifyHeadless = dedicatedWorktreeVerifier(),
    requireEditorChecks: boolean = REQUIRE_DESKTOP_EDITOR_CHECK,
  ) {
    this.now = now;
    this.watchSuspension = watchSuspension;
    this.verifyHeadless = verifyHeadless;
    this.requireEditorChecks = requireEditorChecks;
    this.clock = new AwakeClock(now);
    this.startedAwake = this.clock.now();
    this.groupLock = new DesktopGroupLock(now);
    // A grant given or ended changes what a phone sees of the directory.
    this.groupLock.onChange = () => this.onDirectoryChange?.();
  }

  /** Liveness time: wall time without the spans the Host machine slept. */
  private awake(): number {
    return this.clock.now();
  }

  beat(input: unknown): {
    projectDirectoryRevision?: string;
    groupLock: ReturnType<DesktopGroupLock["beat"]>;
    removalLease: ReturnType<DesktopLive["removalLeaseBeat"]>;
  } {
    const value =
      input && typeof input === "object" && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : {};
    if (this.watchSuspension) this.clock.start();
    const clientId =
      typeof value.clientId === "string" && value.clientId ? value.clientId : "legacy";
    const pageToken =
      typeof value.pageToken === "string" && /^[0-9a-f-]{36}$/i.test(value.pageToken)
        ? value.pageToken
        : undefined;
    const revision =
      typeof value.projectDirectoryRevision === "string" &&
      value.projectDirectoryRevision.length > 0 &&
      value.projectDirectoryRevision.length <= 64
        ? value.projectDirectoryRevision
        : undefined;
    let directoryChanged = false;
    if (Object.hasOwn(value, "projectDirectory")) {
      const projection = parseDesktopProjectDirectory(value.projectDirectory);
      directoryChanged =
        JSON.stringify(this.directories.get(clientId)?.value) !== JSON.stringify(projection);
      this.directories.set(clientId, {
        at: this.awake(),
        value: projection,
        revision: projection ? revision : undefined,
      });
    } else if (revision) {
      const previous = this.directories.get(clientId);
      if (previous?.value && previous.revision === revision) previous.at = this.awake();
    }
    this.clients.set(clientId, this.awake());
    this.removalPages.set(clientId, pageToken);
    this.removalSeen.set(clientId, this.awake());
    for (const [id, beatAt] of this.clients) {
      if (this.awake() - beatAt <= DESKTOP_BEAT_STALE_MS) continue;
      this.clients.delete(id);
      // Heartbeat expiry is not proof that native PTYs have exited.
      if (this.directories.delete(id)) directoryChanged = true;
    }
    if (directoryChanged) this.onDirectoryChange?.();
    this.onRemovalHeartbeat?.();
    return {
      groupLock: this.groupLock.beat(clientId, value.groupLock),
      removalLease: this.removalLeaseBeat(value),
      ...(revision && this.directories.get(clientId)?.revision === revision
        ? { projectDirectoryRevision: revision }
        : {}),
    };
  }

  /**
   * Which desktop snapshots `projectDirectory` still counts. It moves when a snapshot crosses
   * the stale threshold, the one directory change no beat or commit announces.
   */
  freshDirectoryClients(): string {
    return JSON.stringify(
      [...this.directories]
        .filter(([, snapshot]) => this.awake() - snapshot.at <= DESKTOP_BEAT_STALE_MS)
        .map(([clientId]) => clientId)
        .sort(),
    );
  }

  /** Never substitute raw sync records when a desktop privacy snapshot is absent. */
  projectDirectory(
    registered: readonly HostProject[],
    environmentId: string,
    /** What the calling phone earned; without it only open groups show, as for any caller. */
    access: GroupAccess = NO_GROUP_ACCESS,
  ): HostProjectDirectory {
    const snapshots = [...this.directories.values()]
      .filter((snapshot) => this.awake() - snapshot.at <= DESKTOP_BEAT_STALE_MS)
      .sort((a, b) => b.at - a.at);
    if (!snapshots.length || snapshots.some((snapshot) => !snapshot.value))
      return { version: 1, privacyReady: false, groups: [], projects: [] };
    const valid = snapshots.map((snapshot) => snapshot.value!);
    const excludedGroups = new Set(valid.flatMap((snapshot) => snapshot.excludedGroupIds));
    const excludedPaths = new Set(
      valid.flatMap((snapshot) => snapshot.excludedPaths.map(directoryPathKey)),
    );
    for (const snapshot of valid)
      for (const project of snapshot.projects)
        if (project.groupId && excludedGroups.has(project.groupId))
          excludedPaths.add(directoryPathKey(project.cwd));
    const groups = new Map<string, DesktopProjectDirectory["groups"][number]>();
    const paths = new Map<string, DesktopProjectDirectory["projects"][number]>();
    for (const snapshot of valid) {
      for (const group of snapshot.groups)
        if (!excludedGroups.has(group.id) && !groups.has(group.id)) groups.set(group.id, group);
      for (const project of snapshot.projects) {
        const key = directoryPathKey(project.cwd);
        if (excludedPaths.has(key) || (project.groupId && excludedGroups.has(project.groupId)))
          continue;
        if (!paths.has(key)) paths.set(key, project);
      }
    }
    const concealed = this.concealedView(valid, excludedGroups, access);
    for (const group of concealed.opened) groups.set(group.id, group);
    for (const project of concealed.projects) {
      const key = directoryPathKey(project.cwd);
      if (!paths.has(key)) paths.set(key, project);
    }
    const projects: HostProjectDirectory["projects"] = [];
    const registeredByPath = new Map<string, HostProject[]>();
    for (const project of registered) {
      const key = directoryPathKey(project.cwd);
      registeredByPath.set(key, [...(registeredByPath.get(key) ?? []), project]);
    }
    // The desktop projection owns visibility and order; historical host records
    // must not resurrect projects removed or archived from the desktop rail.
    for (const [key, projection] of paths) {
      const matches = registeredByPath.get(key) ?? [];
      if (matches.length) {
        // One entry per folder: legacy rows spelling the same path differently stay in
        // the store (their sessions reference them) but are not listed twice. Prefer the
        // row spelled exactly like the desktop, then the lowest id; the session list
        // merges the other rows' sessions into the listed one.
        const project = [...matches].sort(
          (a, b) =>
            Number(b.cwd === projection.cwd) - Number(a.cwd === projection.cwd) ||
            a.id.localeCompare(b.id),
        )[0];
        // Sessions of the folded rows still carry their own id; phones accept them through this list.
        const aliasIds = matches.filter((row) => row.id !== project.id).map((row) => row.id);
        projects.push({
          ...project,
          ...projection,
          cwd: project.cwd,
          registered: true,
          ...(aliasIds.length ? { aliasIds } : {}),
        });
      } else
        projects.push({
          ...projection,
          id: hostProjectId(environmentId, projection.cwd),
          registered: false,
        });
    }
    return {
      version: 1,
      privacyReady: true,
      groups: [...groups.values()],
      projects,
      ...(concealed.locked.length ? { lockedGroups: concealed.locked } : {}),
      ...(access.hiddenList ? { hiddenGroups: concealed.hidden } : {}),
    };
  }

  /**
   * Locked groups by name, opened where this device holds a grant (a nested group is
   * reachable only through an open parent), and hidden group names for a device that
   * passed the hidden-list password. Hidden groups never reveal their projects.
   */
  private concealedView(
    snapshots: readonly DesktopProjectDirectory[],
    excludedGroups: ReadonlySet<string>,
    access: GroupAccess,
  ) {
    const locked = new Map<string, DesktopConcealedGroups["locked"][number]>();
    const hidden = new Map<string, DesktopConcealedGroups["hidden"][number]>();
    for (const snapshot of snapshots) {
      for (const group of snapshot.concealed?.locked ?? [])
        if (excludedGroups.has(group.id) && !locked.has(group.id)) locked.set(group.id, group);
      for (const group of snapshot.concealed?.hidden ?? [])
        if (excludedGroups.has(group.id) && !hidden.has(group.id)) hidden.set(group.id, group);
    }
    const reachable = (group: DesktopConcealedGroups["locked"][number], depth = 0): boolean => {
      const parent = group.parentId ? locked.get(group.parentId) : undefined;
      if (!parent) return true;
      return depth < 32 && access.groupIds.has(parent.id) && reachable(parent, depth + 1);
    };
    const stubs: NonNullable<HostProjectDirectory["lockedGroups"]> = [];
    const opened: DesktopProjectDirectory["groups"] = [];
    const projects: DesktopProjectDirectory["projects"] = [];
    for (const entry of locked.values()) {
      if (!reachable(entry)) continue;
      const { parentId: _parentId, projects: rows, ...group } = entry;
      if (access.groupIds.has(entry.id)) {
        opened.push(group);
        projects.push(...rows);
      } else
        stubs.push({
          id: group.id,
          name: group.name,
          ...(group.color ? { color: group.color } : {}),
          ...(group.appearance ? { appearance: group.appearance } : {}),
        });
    }
    return { locked: stubs, opened, projects, hidden: [...hidden.values()] };
  }

  private clientAlive(clientId: string): boolean {
    const beatAt = this.clients.get(clientId);
    return beatAt !== undefined && this.awake() - beatAt <= DESKTOP_BEAT_STALE_MS;
  }

  /** Whether the desktop reports itself alive; undefined if it never has. */
  alive(): boolean | undefined {
    if (this.clients.size === 0) return undefined;
    return [...this.clients.keys()].some((id) => this.clientAlive(id));
  }
}
