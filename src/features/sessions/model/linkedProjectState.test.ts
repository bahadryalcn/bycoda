import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetProjectRepositoryReads } from "../../projects/model/projectRepositories";
import { pathKey } from "../../../shared/lib/paths";
import {
  loadPinnedSessionsCollapsed,
  loadReminderSessionsCollapsed,
  loadSessionFolders,
  savePinnedSessionsCollapsed,
  saveSessionFolders,
  type SessionFolder,
} from "./sessionFolders";
import { loadSessionOrder, saveSessionOrder } from "./sessionOrder";

const PC = "G:\\Projects\\shop";
const MAC = "remote://mac-env/Users/me/shop";
const OTHER_PC = "G:\\Projects\\other";
const OTHER_MAC = "remote://mac-env/Users/me/other";

const folder = (id: string): SessionFolder => ({
  id,
  name: id,
  sessionIds: [`${id}-session`],
  collapsed: false,
});

/** Desktop-local arrangement belongs to the project row: both copies of a repository share it. */
describe("folders, manual order and collapsed state of a project on two computers", () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
    localStorage.setItem(
      "bycoda.recentProjects",
      JSON.stringify([PC, MAC, OTHER_PC, OTHER_MAC].map((path) => ({ path, openedAt: 1 }))),
    );
    localStorage.setItem(
      "bycoda.projectRepositories",
      JSON.stringify({
        [pathKey(PC)]: "github.com/acme/shop",
        [pathKey(MAC)]: "github.com/acme/shop",
        [pathKey(OTHER_PC)]: "github.com/acme/other",
        [pathKey(OTHER_MAC)]: "github.com/someone-else/other",
      }),
    );
    resetProjectRepositoryReads();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reads the same folders whichever copy is open", () => {
    saveSessionFolders(PC, [folder("work")]);
    expect(loadSessionFolders(MAC).map((entry) => entry.id)).toEqual(["work"]);
    saveSessionFolders(MAC, [folder("work"), folder("review")]);
    expect(loadSessionFolders(PC).map((entry) => entry.id)).toEqual(["work", "review"]);
  });

  it("reads the same manual order and collapsed state whichever copy is open", () => {
    saveSessionOrder(MAC, { pinned: ["b", "a"] });
    expect(loadSessionOrder(PC)).toEqual({ pinned: ["b", "a"] });
    savePinnedSessionsCollapsed(PC, true);
    expect(loadPinnedSessionsCollapsed(MAC)).toBe(true);
    expect(loadReminderSessionsCollapsed(MAC)).toBe(false);
  });

  it("keeps projects that only share a name apart", () => {
    saveSessionFolders(OTHER_PC, [folder("mine")]);
    expect(loadSessionFolders(OTHER_MAC)).toEqual([]);
    expect(loadSessionFolders(PC)).toEqual([]);
  });

  it("does not move arrangements saved under another copy's own path", () => {
    // Saved before the copies were linked: not migrated, the row path owns the arrangement now.
    localStorage.setItem("bycoda.sessionFolders", JSON.stringify({ [MAC]: [folder("old")] }));
    expect(loadSessionFolders(MAC)).toEqual([]);
  });
});
