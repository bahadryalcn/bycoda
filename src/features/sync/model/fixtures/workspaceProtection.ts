import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeLockSnapshot } from "../../../group-lock/model/lockState";
import { pathKey } from "../../../../shared/lib/paths";
import { fakeHost, HOST, makeDesktop, openTarget, settles } from "./syncDesktops";

type Desktop = Awaited<ReturnType<typeof makeDesktop>>;
type Host = ReturnType<typeof fakeHost>;

export const PASSWORD = "a long test password";
export const ROOT = "/home/w/wallet";
export const RENAMED = "/home/w/renamed-wallet";
/** What the machine of `ROOT` calls that folder when it is a symlink. */
export const REAL = "/actual/wallet";

export function useWorkspaceDesktops(): void {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("crypto", {
      randomUUID: () => "00000000-0000-4000-8000-000000000000",
      getRandomValues: (array: Uint8Array) => array.fill(7),
      subtle: {
        importKey: async () => "key",
        deriveBits: async () => new Uint8Array(32).fill(1),
      },
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}

export const group = (id: string) => ({ id, name: id, collapsed: false });
export const link = (root: string) => ({
  ...group("wallet"),
  workspaceFile: `${root}/wallet.code-workspace`,
  workspaceFolders: [`${root}/mobile`],
});

/** Computer `name`, which opens every other one; `real` is what W calls its root. */
export async function computer(name: string, real = ROOT): Promise<Desktop> {
  const d = await makeDesktop(`machine-${name.toLowerCase()}`);
  d.projects.setLocalHostEnvironmentId(name);
  d.remoteProjects.setRemoteOpenTargets(
    ["W", "M", "X"]
      .filter((other) => other !== name)
      .map((other) => {
        const target = openTarget(other);
        const request: typeof target.request = async (method, params) => {
          const opened = await target.request(method, params);
          return other === "W" && opened.cwd === ROOT ? { ...opened, cwd: real } : opened;
        };
        return { ...target, request };
      }),
  );
  return d;
}

/** Links the workspace to `root` on `d`, whatever it knew of it before. */
export async function linkHere(d: Desktop, root: string): Promise<void> {
  d.activate();
  await d.recents.rememberProject(`${root}/mobile`);
  const groups = d.groups.loadProjectGroups().filter(({ id }) => id !== "wallet");
  const { syncedWorkspace, elsewhere, lockable } =
    d.groups.loadProjectGroups().find(({ id }) => id === "wallet") ?? {};
  d.groups.saveProjectGroups([...groups, { ...link(root), syncedWorkspace, elsewhere, lockable }]);
  d.groups.saveProjectGroupAssignments({
    ...d.groups.loadProjectGroupAssignments(),
    [pathKey(`${root}/mobile`)]: "wallet",
  });
}

/** What is protected on `d` for somebody who has opened nothing. */
export function lockOf(d: Desktop) {
  d.activate();
  const groups = d.groups.loadProjectGroups();
  return computeLockSnapshot({
    groups,
    assignments: d.groups.loadProjectGroupAssignments(groups),
    hasPassword: d.lock.getGroupLockView().hasPassword,
    unlocked: new Set(),
    hiddenGroupIds: new Set(d.lock.readSavedHiddenGroupIds()),
  });
}

/** What `d` shows of the workspace then; `#` is its header. */
export function shown(d: Desktop): string[] {
  const lock = lockOf(d);
  const groups = d.groups.loadProjectGroups();
  const offered = d.projects
    .remoteOnlyProjects()
    .filter((item) => !item.groupId || !lock.lockedGroupIds.has(item.groupId));
  return [
    ...groups.filter(({ id }) => id === "wallet" && !lock.lockedGroupIds.has(id)).map(() => "#"),
    ...[
      ...d.recents.loadRecents().map((item) => item.path),
      ...offered.map(d.projects.remoteOnlyProjectPath),
    ].filter((path) => path.includes("wallet") && !lock.lockedProjectKeys.has(pathKey(path))),
  ];
}

type Kind = "hidden" | "locked";
export const protect = async (d: Desktop, kind: Kind, id: string) => {
  d.activate();
  expect(await (kind === "hidden" ? d.lock.hideGroup(id) : d.lock.makeGroupLockable(id))).toBe(
    true,
  );
};
export const release = async (d: Desktop, kind: Kind, id: string) => {
  d.activate();
  await d.lock.authorizeHiddenGroups(PASSWORD);
  if (kind === "hidden") expect(await d.lock.restoreHiddenGroup(id)).toBe(true);
  else expect(await d.lock.removeGroupLock(id, PASSWORD)).toMatchObject({ ok: true });
};

const TABLE = ([["wallet"], ["team"], ["wallet", "team"]] as const).flatMap((on) =>
  (["same folder", "other folder", "symlink"] as const).flatMap((folder) =>
    (["link", "unlink", "rename", "delete parent", "unhide"] as const).map(
      (change) => [on.join(" and "), folder, change, on] as const,
    ),
  ),
);

/**
 * A workspace that several computers keep: no computer shows any of its projects while any of its
 * protections holds, and every computer shows them again once the last one is gone. Each kind of
 * protection has a test file of its own, so that both run at the same time.
 */
export function protectionTable(kind: Kind): void {
  describe(`a workspace that is ${kind} on several computers`, () => {
    useWorkspaceDesktops();

    it.each(TABLE)(
      "through %s, %s, then %s",
      async (_on, folder, change, on) => {
        const host: Host = fakeHost();
        const w = await computer("W");
        w.groups.saveProjectGroups([group("team"), link(ROOT)]);
        await linkHere(w, ROOT);
        w.groups.setProjectGroupAssignment(ROOT, "team");
        await w.lock.setLockPassword(PASSWORD);
        for (const id of on) await protect(w, kind, id);
        await w.cycle(host);

        const real = folder === "symlink" ? REAL : ROOT;
        const m = await computer("M", real);
        if (folder === "other folder") {
          m.groups.saveProjectGroups([group("team"), link("/mac/wallet")]);
          await linkHere(m, "/mac/wallet");
        }
        const x = await computer("X", real);
        const all = [w, m, x];
        /** Folders that a computer took out of the workspace itself. */
        const leftOut: string[] = [];
        const round = async (when: string) => {
          for (let turn = 0; turn < 2; turn += 1)
            for (const d of all) {
              await d.cycle(host);
              const open = shown(d).filter(
                (path) => !leftOut.some((left) => path.replace(/^remote:\/\/\w/, "") === left),
              );
              expect({ when, turn, open }).toEqual({ when, turn, open: [] });
            }
        };
        await round("before");

        let left: string[] = [...on];
        switch (change) {
          case "link":
            await linkHere(x, "/x/wallet");
            break;
          case "unlink": {
            const d = folder === "other folder" ? m : x;
            if (d === x) {
              await linkHere(x, "/x/wallet");
              await round("linked");
            }
            d.activate();
            leftOut.push(d === x ? "/x/wallet" : "/mac/wallet");
            d.groups.unlinkProjectGroup("wallet");
            break;
          }
          case "rename": {
            w.activate();
            const { forgetSeenProject } = await import("../syncGroups");
            forgetSeenProject(ROOT);
            w.groups.rebaseProjectGroupAssignment(
              ROOT,
              RENAMED,
              w.projects.projectIdForPath(RENAMED),
            );
            w.recents.replaceProjectPath(ROOT, RENAMED);
            break;
          }
          case "delete parent":
            w.activate();
            expect(w.groups.deleteProjectGroup("team")).toBe(true);
            left = left.filter((id) => id !== "team");
            break;
          case "unhide":
            if (left.length > 1) await release(w, kind, left.pop()!);
            break;
        }
        if (left.length > 0) {
          await round("after");
          // A computer that meets the Host only now has nothing but its records.
          const late = await computer("L", real);
          await late.cycle(host);
          expect(shown(late).filter((path) => !leftOut.some((p) => path.endsWith(p)))).toEqual([]);
        }

        for (const id of left) await release(w, kind, id);
        for (let turn = 0; turn < 2; turn += 1) for (const d of all) await d.cycle(host);
        await settles(host, all);
        for (const d of all) {
          expect(d.peerState.takeOutbox(HOST)).toEqual([]);
          expect(lockOf(d).lockedGroupIds.size).toBe(0);
          const open = shown(d);
          expect(open).toContain("#");
          for (const { path } of d.recents.loadRecents()) expect(open).toContain(path);
          expect(open).toContain(d === w ? `${ROOT}/mobile` : `remote://W${ROOT}/mobile`);
        }
      },
      20_000,
    );
  });
}
