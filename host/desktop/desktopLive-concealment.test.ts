import { expect, it } from "vitest";
import { DESKTOP_BEAT_STALE_MS, DesktopLive } from "./desktopLive";

const OPEN = { cwd: "C:/open", name: "Open" };
const report = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  groups: [],
  excludedPaths: [],
  excludedGroupIds: [],
  archivedPaths: [],
  projects: [OPEN],
  ...extra,
});
const locked = {
  excludedPaths: ["c:/secret"],
  excludedGroupIds: ["vault"],
  concealed: {
    locked: [
      {
        id: "vault",
        name: "Vault",
        projects: [{ cwd: "C:/secret", name: "Secret", groupId: "vault" }],
      },
    ],
    hidden: [],
    order: ["vault"],
  },
};
/** Whether a phone that opened `groups` may be told answers that cannot name their projects. */
function nothingConcealed(reports: Record<string, unknown>[], groups: string[] = []) {
  const live = new DesktopLive();
  for (const [index, projectDirectory] of reports.entries())
    live.beat({ clientId: `window-${index}`, projectDirectory });
  return live.nothingConcealed({ groupIds: new Set(groups), hiddenList: false });
}

it("holds beside projects that are only archived or no longer listed", () => {
  // The Host still has a row for a removed project; the desktop simply does not report it.
  expect(nothingConcealed([report()])).toBe(true);
  expect(nothingConcealed([report({ excludedPaths: ["c:/old"], archivedPaths: ["c:/old"] })])).toBe(
    true,
  );
});

it("fails beside a locked group until this phone opened it", () => {
  expect(nothingConcealed([report(locked)])).toBe(false);
  expect(nothingConcealed([report(locked)], ["vault"])).toBe(true);
  expect(nothingConcealed([report({ ...locked, concealed: "damaged" })], ["vault"])).toBe(false);
});

it("fails beside a hidden project, and one that another window reports as only archived", () => {
  const hidden = report({
    excludedPaths: ["c:/secret"],
    excludedGroupIds: ["private"],
    concealed: { locked: [], hidden: [{ id: "private", name: "Private" }], order: [] },
  });
  expect(nothingConcealed([hidden])).toBe(false);
  const archived = report({ excludedPaths: ["c:/secret"], archivedPaths: ["c:/secret"] });
  expect(nothingConcealed([hidden, archived])).toBe(false);
});

it("fails without a current desktop, or with one that does not say what is archived", () => {
  expect(nothingConcealed([])).toBe(false);
  expect(nothingConcealed([report({ archivedPaths: undefined })])).toBe(false);
  expect(nothingConcealed([report(), report({ archivedPaths: [7] })])).toBe(false);
  let now = 0;
  const live = new DesktopLive(() => now);
  live.beat({ clientId: "a", projectDirectory: report() });
  now = DESKTOP_BEAT_STALE_MS + 1;
  expect(live.nothingConcealed({ groupIds: new Set(), hiddenList: false })).toBe(false);
});

it("never forwards the archived paths to a phone", () => {
  const live = new DesktopLive();
  live.beat({
    clientId: "a",
    projectDirectory: report({ excludedPaths: ["c:/old"], archivedPaths: ["c:/old"] }),
  });
  const rows = [{ id: "old", cwd: "C:\\old", name: "Old" }];
  const access = { groupIds: new Set<string>(), hiddenList: true };
  expect(JSON.stringify(live.projectDirectory(rows, "host", access))).not.toMatch(/old/i);
});
