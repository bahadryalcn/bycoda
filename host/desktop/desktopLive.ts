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
  HostProjectAppearance,
  HostProjectDirectory,
  HostProjectGroup,
  HostProjectIconGlyph,
  HostProjectMonogram,
  HostSessionLayout,
} from "../../src/features/connections/model/protocol";
import type { HostProjectIcons } from "../../src/shared/model/host-contracts/projects";
import { hostProjectId } from "../../src/features/sync/model/syncProjectId";
import { AwakeClock } from "../../src/shared/lib/time/awakeClock";
import { selectCanonicalProject, workFolderKey } from "../domains/projects/work-visibility";
import {
  DesktopGroupLock,
  NO_GROUP_ACCESS,
  type GroupAccess,
} from "../group-lock/desktop-group-lock";

/** Keep the released strict wire shape for `projects.directory` so installed phones stay readable. */
function releasedAppearance(
  appearance: HostProjectAppearance | undefined,
): HostProjectAppearance | undefined {
  if (!appearance) return undefined;
  const { monogram: _monogram, ...released } = appearance;
  return Object.keys(released).length ? released : undefined;
}

function releasedSessionLayout(
  layout: HostSessionLayout | undefined,
): HostSessionLayout | undefined {
  if (!layout) return undefined;
  return {
    ...layout,
    folders: layout.folders.map(({ icon: _icon, ...folder }) => folder),
  };
}

/** Past this without a heartbeat, the desktop app is gone (closed or crashed). */
export const DESKTOP_BEAT_STALE_MS = 20_000;
/**
 * A desktop silent this long no longer blocks a clean, non-forced worktree removal on an
 * unattended Host (it may only be reconnecting before that). See `withRemovalLease`.
 */
export const DESKTOP_UNATTENDED_GRACE_MS = 2 * 60_000;
const EDITORS_REFUSED =
  "Save or close unsaved files under this worktree in the desktop before removing it.";

/**
 * What one desktop answered to a removal-lease request. Its grant covers native terminals only:
 * unsaved editor text is checked by the Host itself against its draft store. Reason `editors`
 * means the desktop could not hand its pending editor text to the Host first.
 */
type RemovalLeaseResult = { granted: boolean; reason?: string };
type DirectoryRow = HostProject & {
  explicitlyOpened?: boolean;
  aliasIds?: string[];
  aliasCwds?: string[];
};

// A project directory read normalizes every registered and projected folder. The key is the
// store's own folder key, a pure function of the spelling, so it is computed once per spelling.
const directoryPathKeys = new Map<string, string>();
function directoryPathKey(path: string): string {
  let result = directoryPathKeys.get(path);
  if (result === undefined) {
    result = workFolderKey(path);
    if (directoryPathKeys.size >= 8192) directoryPathKeys.clear();
    directoryPathKeys.set(path, result);
  }
  return result;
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
      // Placement is display only; `placeGroups` checks it against what a phone may see.
      ...(text(group.parentId, 200) ? { parentId: group.parentId } : {}),
      ...(Number.isInteger(group.memberIndex) &&
      (group.memberIndex as number) >= 0 &&
      (group.memberIndex as number) <= 10000
        ? { memberIndex: group.memberIndex as number }
        : {}),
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
  const archivedPaths =
    Array.isArray(value.archivedPaths) &&
    value.archivedPaths.length <= 10000 &&
    value.archivedPaths.every((path) => text(path, 4096))
      ? value.archivedPaths
      : undefined;
  return {
    version: 1,
    groups,
    projects,
    excludedPaths: value.excludedPaths,
    excludedGroupIds: value.excludedGroupIds,
    ...(archivedPaths ? { archivedPaths } : {}),
    ...(concealed ? { concealed } : {}),
  };
}

/** Malformed concealed data is dropped whole: nothing is revealed from a doubtful snapshot. */
function parseConcealedGroups(input: unknown): DesktopConcealedGroups | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const raw = input as { locked?: unknown; hidden?: unknown; order?: unknown };
  if (!Array.isArray(raw.locked) || !Array.isArray(raw.hidden) || !Array.isArray(raw.order)) return;
  if (raw.locked.length > 10000 || raw.hidden.length > 10000 || raw.order.length > 20000) return;
  if (!raw.order.every((id) => typeof id === "string" && !!id.trim() && id.length <= 200)) return;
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
    order: raw.order,
  };
}

/** Far past the rail's own nesting (a workspace in a group); a longer chain is not trusted. */
const MAX_GROUP_DEPTH = 8;

/**
 * Keeps a group's place only where the phone already sees its parent as an open group. A locked,
 * hidden or missing parent, a cycle and an over-deep chain all leave a plain top-level group.
 * `memberIndex` never exceeds the parent's listed projects, so it cannot count concealed ones.
 */
function placeGroups<T extends Pick<HostProjectGroup, "id" | "parentId" | "memberIndex">>(
  rows: readonly T[],
  open: ReadonlyMap<string, HostProjectGroup>,
  projects: HostProjectDirectory["projects"],
): T[] {
  const counts = new Map<string, number>();
  for (const { groupId } of projects)
    if (groupId) counts.set(groupId, (counts.get(groupId) ?? 0) + 1);
  return rows.map(({ parentId, memberIndex, ...row }) => {
    let ancestor = parentId;
    for (let depth = 1; ancestor !== undefined; depth += 1) {
      if (ancestor === row.id || depth >= MAX_GROUP_DEPTH || !open.has(ancestor)) break;
      ancestor = open.get(ancestor)!.parentId;
      // An ancestor the phone cannot see only ends the chain above a visible parent.
      if (ancestor !== undefined && !open.has(ancestor)) ancestor = undefined;
    }
    const placed = parentId !== undefined && ancestor === undefined;
    return {
      ...row,
      ...(placed ? { parentId } : {}),
      ...(placed && memberIndex !== undefined
        ? { memberIndex: Math.min(memberIndex, counts.get(parentId) ?? 0) }
        : {}),
    } as T;
  });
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
              const timeout = setTimeout(() => resolve({ granted: false }), 15_000);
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

  constructor(
    now: () => number = Date.now,
    watchSuspension: boolean = now === Date.now,
    verifyHeadless = dedicatedWorktreeVerifier(),
  ) {
    this.now = now;
    this.watchSuspension = watchSuspension;
    this.verifyHeadless = verifyHeadless;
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
    // A closed window (each has its own client id) never beats again. The native lease that a
    // live client grants covers every PTY of its app, so after the grace a long-silent client no
    // longer has to answer removal leases. Pruning only while a client beats keeps a Host that
    // has seen a desktop off the headless path.
    for (const [id, seenAt] of this.removalSeen) {
      if (id === clientId || this.awake() - seenAt <= DESKTOP_UNATTENDED_GRACE_MS) continue;
      this.removalSeen.delete(id);
      this.removalPages.delete(id);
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
    registered: readonly DirectoryRow[],
    environmentId: string,
    /** What the calling phone earned; without it only open groups show, as for any caller. */
    access: GroupAccess = NO_GROUP_ACCESS,
  ): HostProjectDirectory {
    const full = this.projectDirectoryFull(registered, environmentId, access);
    if (!full.privacyReady) return full;
    return {
      ...full,
      groups: full.groups.map(({ appearance, ...group }) => {
        const next = releasedAppearance(appearance);
        return { ...group, ...(next ? { appearance: next } : {}) };
      }),
      projects: full.projects.map(({ appearance, sessionLayout, ...project }) => {
        const nextAppearance = releasedAppearance(appearance);
        const nextLayout = releasedSessionLayout(sessionLayout);
        return {
          ...project,
          ...(nextAppearance ? { appearance: nextAppearance } : {}),
          ...(nextLayout ? { sessionLayout: nextLayout } : {}),
        };
      }),
      ...(full.lockedGroups
        ? {
            lockedGroups: full.lockedGroups.map(({ appearance, ...group }) => {
              const next = releasedAppearance(appearance);
              return { ...group, ...(next ? { appearance: next } : {}) };
            }),
          }
        : {}),
    };
  }

  /**
   * Capability-gated (`projects.icons.v1`) companion to `projectDirectory`: delivers
   * desktop-resolved monograms and session-folder icons only for visible entries, without
   * adding keys to the frozen `projects.directory` wire schema.
   */
  projectIcons(
    registered: readonly DirectoryRow[],
    environmentId: string,
    access: GroupAccess = NO_GROUP_ACCESS,
  ): HostProjectIcons {
    const full = this.projectDirectoryFull(registered, environmentId, access);
    const monograms: Record<string, HostProjectMonogram> = {};
    const folderIcons: Record<string, Record<string, HostProjectIconGlyph>> = {};
    if (!full.privacyReady) return { monograms, folderIcons };
    for (const group of full.groups) {
      if (group.appearance?.monogram) monograms[group.id] = group.appearance.monogram;
    }
    for (const group of full.lockedGroups ?? []) {
      if (group.appearance?.monogram) monograms[group.id] = group.appearance.monogram;
    }
    for (const project of full.projects) {
      if (project.appearance?.monogram) monograms[project.id] = project.appearance.monogram;
      const icons: Record<string, HostProjectIconGlyph> = {};
      for (const folder of project.sessionLayout?.folders ?? []) {
        if (folder.icon) icons[folder.id] = folder.icon;
      }
      if (Object.keys(icons).length) folderIcons[project.id] = icons;
    }
    return { monograms, folderIcons };
  }

  /** What the desktop windows report now; nothing while one of them reports no valid privacy. */
  private freshDirectories(): DesktopProjectDirectory[] | undefined {
    const snapshots = [...this.directories.values()]
      .filter((snapshot) => this.awake() - snapshot.at <= DESKTOP_BEAT_STALE_MS)
      .sort((a, b) => b.at - a.at);
    if (!snapshots.length || snapshots.some((snapshot) => !snapshot.value)) return;
    return snapshots.map((snapshot) => snapshot.value!);
  }

  /**
   * The one rule for a project that several folders were merged into: it is as protected as each of
   * them. A folder is protected while a window excludes it, unless this caller opened every locked
   * group that window files it in. A folder no window lists has the protection of the folder it is in.
   */
  private protectedFolders(
    valid: readonly DesktopProjectDirectory[],
    openedGroupIds: ReadonlySet<string>,
  ): (folders: readonly string[]) => boolean {
    const { folders, listed } = this.protectedFolderKeys(valid, openedGroupIds);
    const parents = [...folders].map((folder) => folder + "/");
    return (paths) =>
      paths.some((path) => {
        const key = directoryPathKey(path);
        return (
          folders.has(key) || (!listed.has(key) && parents.some((parent) => key.startsWith(parent)))
        );
      });
  }

  private protectedFolderKeys(
    valid: readonly DesktopProjectDirectory[],
    openedGroupIds: ReadonlySet<string>,
  ) {
    const excludedGroups = new Set(valid.flatMap((snapshot) => snapshot.excludedGroupIds));
    const folders = new Set<string>();
    const listed = new Set<string>();
    for (const { projects, excludedPaths, concealed } of valid) {
      const opened = new Set<string>();
      const locked: string[] = [];
      for (const group of concealed?.locked ?? [])
        if (excludedGroups.has(group.id))
          for (const { cwd } of group.projects) {
            const key = directoryPathKey(cwd);
            listed.add(key);
            if (openedGroupIds.has(group.id)) opened.add(key);
            else locked.push(key);
          }
      for (const path of excludedPaths) {
        const key = directoryPathKey(path);
        if (!opened.has(key)) folders.add(key);
      }
      for (const { cwd, groupId } of projects) {
        const key = directoryPathKey(cwd);
        listed.add(key);
        if (groupId && excludedGroups.has(groupId) && !opened.has(key)) folders.add(key);
      }
      for (const key of locked) folders.add(key);
    }
    return { folders, listed };
  }

  /**
   * For readers that hold only the desktop's list of visible folders, which cannot say that another
   * folder of the same project is locked or hidden. Without a current report nothing is known to be
   * open, so the project counts as protected.
   */
  protects(folders: readonly string[]): boolean {
    const valid = this.freshDirectories();
    return !valid || this.protectedFolders(valid, new Set())(folders);
  }

  /**
   * Whether no project is hidden or locked for this caller. Archived projects and Host records the
   * desktop no longer lists are not. Without a current report, or with one that does not say what is
   * only archived, the answer is no. It stays on the Host: a phone learns no name, path or count.
   */
  nothingConcealed(access: GroupAccess): boolean {
    const valid = this.freshDirectories();
    if (!valid || valid.some(({ archivedPaths }) => !archivedPaths)) return false;
    const excludedGroups = new Set(valid.flatMap((snapshot) => snapshot.excludedGroupIds));
    const { opened } = this.concealedView(valid, excludedGroups, access);
    const concealing = valid.map((snapshot) => {
      const archived = new Set(snapshot.archivedPaths);
      return {
        ...snapshot,
        excludedPaths: snapshot.excludedPaths.filter((path) => !archived.has(path)),
      };
    });
    return !this.protectedFolderKeys(concealing, new Set(opened.map(({ id }) => id))).folders.size;
  }

  private projectDirectoryFull(
    registered: readonly DirectoryRow[],
    environmentId: string,
    access: GroupAccess = NO_GROUP_ACCESS,
  ): HostProjectDirectory {
    const valid = this.freshDirectories();
    if (!valid) return { version: 1, privacyReady: false, groups: [], projects: [] };
    // A desktop can still report a folder by the link its merged project was registered under.
    const links = new Map(
      registered.flatMap(({ cwd, aliasCwds = [] }) =>
        aliasCwds.map((link) => [directoryPathKey(link), directoryPathKey(cwd)] as const),
      ),
    );
    for (const { cwd } of registered) links.delete(directoryPathKey(cwd));
    const folderKey = (cwd: string) => {
      const key = directoryPathKey(cwd);
      return links.get(key) ?? key;
    };
    const excludedGroups = new Set(valid.flatMap((snapshot) => snapshot.excludedGroupIds));
    const excludedPaths = new Set(
      valid.flatMap((snapshot) => snapshot.excludedPaths.map(folderKey)),
    );
    for (const snapshot of valid)
      for (const project of snapshot.projects)
        if (project.groupId && excludedGroups.has(project.groupId))
          excludedPaths.add(folderKey(project.cwd));
    const groups = new Map<string, DesktopProjectDirectory["groups"][number]>();
    const paths = new Map<string, DesktopProjectDirectory["projects"][number]>();
    const concealed = this.concealedView(valid, excludedGroups, access);
    const protects = this.protectedFolders(valid, new Set(concealed.opened.map(({ id }) => id)));
    const concealedKeys = new Set(
      registered
        .filter(({ cwd, aliasCwds }) => aliasCwds?.length && protects([cwd, ...aliasCwds]))
        .map(({ cwd }) => directoryPathKey(cwd)),
    );
    for (const snapshot of valid) {
      for (const group of snapshot.groups)
        if (!excludedGroups.has(group.id) && !groups.has(group.id)) groups.set(group.id, group);
      for (const project of snapshot.projects) {
        const key = folderKey(project.cwd);
        if (
          excludedPaths.has(key) ||
          concealedKeys.has(key) ||
          (project.groupId && excludedGroups.has(project.groupId))
        )
          continue;
        if (!paths.has(key)) paths.set(key, project);
      }
    }
    for (const group of concealed.opened) groups.set(group.id, group);
    for (const project of concealed.projects) {
      const key = folderKey(project.cwd);
      if (!paths.has(key) && !concealedKeys.has(key)) paths.set(key, project);
    }
    const projects: HostProjectDirectory["projects"] = [];
    // An explicit open can add a folder before it exists in the desktop rail.
    // Historical Host records alone never confer visibility.
    const privatePaths = [...excludedPaths];
    for (const project of registered) {
      const key = directoryPathKey(project.cwd);
      if (
        project.explicitlyOpened &&
        !paths.has(key) &&
        !concealedKeys.has(key) &&
        !privatePaths.some((path) => key === path || key.startsWith(path + "/"))
      )
        paths.set(key, { cwd: project.cwd, name: project.name });
    }
    const registeredByPath = new Map<string, DirectoryRow[]>();
    for (const { explicitlyOpened: _explicitlyOpened, ...project } of registered) {
      const key = directoryPathKey(project.cwd);
      registeredByPath.set(key, [...(registeredByPath.get(key) ?? []), project]);
    }
    for (const [key, projection] of paths) {
      const matches = registeredByPath.get(key) ?? [];
      if (matches.length) {
        // One entry per folder, whatever the desktop's spelling: the store chooses the same row.
        const {
          aliasIds: _merged,
          aliasCwds: _links,
          ...project
        } = selectCanonicalProject(matches);
        // Phones and caches still hold the ids merged into this one; they accept them through
        // this list, like a second row that reaches the folder through a link.
        const aliasIds = matches
          .flatMap((row) => [row.id, ...(row.aliasIds ?? [])])
          .filter((id) => id !== project.id);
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
    // Filtered to the shown ids, so a concealed group leaves no gap in the order.
    const shown = new Set([...groups.keys(), ...concealed.locked.map(({ id }) => id)]);
    const order = [
      ...new Set([...valid.flatMap((snapshot) => snapshot.concealed?.order ?? []), ...shown]),
    ].filter((id) => shown.has(id));
    const position = new Map(order.map((id, index) => [id, index]));
    const inRailOrder = (a: { id: string }, b: { id: string }) =>
      position.get(a.id)! - position.get(b.id)!;
    return {
      version: 1,
      privacyReady: true,
      groups: placeGroups([...groups.values()].sort(inRailOrder), groups, projects),
      projects,
      ...(concealed.locked.length
        ? {
            lockedGroups: placeGroups(concealed.locked.sort(inRailOrder), groups, projects),
            groupOrder: order,
          }
        : {}),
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
      const { projects: rows, ...group } = entry;
      if (access.groupIds.has(entry.id)) {
        opened.push(group);
        projects.push(...rows);
      } else {
        const { collapsed: _collapsed, ...stub } = group;
        stubs.push(stub);
      }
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
