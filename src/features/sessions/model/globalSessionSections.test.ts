import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../data/sessionStore";
import {
  buildGlobalSessionSections,
  DEFAULT_GLOBAL_SESSION_LIST_PREFS,
  filterSessionsByProjectScope,
  globalSessionQuerySince,
  parseGlobalSessionListPrefs,
  PROJECTLESS_GROUP_KEY,
  visibleGlobalSections,
} from "./globalSessionSections";
import type { GlobalSessionListView } from "./sessionFilters";

function row(id: string, cwd: string, at: number, extra: Partial<SessionSummary> = {}) {
  return {
    id,
    cwd,
    updatedAt: at,
    createdAt: at,
    title: id,
    harness: "codex",
    model: "m",
    runtimeMode: "supervised",
    ...extra,
  } satisfies SessionSummary;
}

const sessions = [
  row("scratch", "~", 9),
  row("a1", "G:/a", 8),
  row("pinned-old", "G:/b", 1, { pinned: true }),
  row("b1", "G:/b", 7),
  row("settled", "G:/a", 6),
  row("pinned-settled", "G:/a", 5, { pinned: true }),
  row("a2", "G:/a", 4),
];
const settled = (session: SessionSummary) => session.id.includes("settled");
const shape = (sections: ReturnType<typeof buildGlobalSessionSections>) =>
  sections.map((section) => [
    section.kind === "group" ? section.key : section.kind,
    section.sessions.map((session) => session.id),
  ]);

describe("buildGlobalSessionSections", () => {
  it("lists Pinned, projects, No project, then the Settled shelf", () => {
    expect(
      shape(
        buildGlobalSessionSections(
          sessions,
          { groupBy: ["project"], sort: "newest" },
          () => "idle",
          settled,
        ),
      ),
    ).toEqual([
      ["pinned", ["pinned-old", "pinned-settled"]],
      ["g:/a", ["a1", "a2"]],
      ["g:/b", ["b1"]],
      ["~", ["scratch"]],
      ["settled", ["settled"]],
    ]);
  });

  it("keeps settled sessions in place when the Settled filter lists only them", () => {
    expect(
      shape(buildGlobalSessionSections(sessions, { groupBy: [], sort: "oldest" }, () => "idle")),
    ).toEqual([
      ["pinned", ["pinned-old", "pinned-settled"]],
      ["", ["a2", "settled", "b1", "a1", "scratch"]],
    ]);
  });

  it("hides collapsed groups unless search expands them", () => {
    const view = { groupBy: ["project"], sort: "newest" } as const;
    const sections = buildGlobalSessionSections(sessions, view, () => "idle", settled);
    const collapsed = new Set(["pinned", "project:g:/a", "settled"]);
    const shown = (expand: boolean) =>
      visibleGlobalSections(sections, view, (key) => collapsed.has(key), expand).flatMap((entry) =>
        entry.shown.map((session) => session.id),
      );
    expect(shown(false)).toEqual(["b1", "scratch"]);
    expect(shown(true)).toHaveLength(sessions.length);
  });

  it("keeps the newest session in view only for collapsed sections that need attention", () => {
    const view = { groupBy: ["state"], sort: "oldest" } as const;
    const states: Record<string, string> = {
      a: "failed",
      b: "failed",
      c: "stopped",
      d: "idle",
      e: "done",
    };
    const rows = [
      row("a", "G:/a", 10),
      row("b", "G:/a", 20),
      row("c", "G:/a", 30),
      row("d", "G:/a", 40),
      row("e", "G:/a", 50),
    ];
    const sections = buildGlobalSessionSections(rows, view, (session) => states[session.id]);
    const shown = (isCollapsed: (key: string) => boolean) =>
      visibleGlobalSections(sections, view, isCollapsed, false).map((entry) =>
        entry.shown.map((session) => session.id),
      );
    // Oldest-first order still keeps the newest failure in view.
    expect(shown(() => true)).toEqual([["b"], [], ["c"], []]);
    expect(shown((key) => key === "state:failed")).toEqual([["b"], ["e"], ["c"], ["d"]]);
  });

  it("lists Working above ordinary Inbox rows and first inside its project", () => {
    const mixed = [
      row("pin", "G:/a", 10, { pinned: true }),
      row("active-idle", "G:/a", 9),
      row("working-bg", "G:/b", 8),
      row("snoozed-later", "G:/a", 7),
      row("active-urgent", "G:/b", 6),
      row("settled-old", "G:/a", 5),
    ];
    const options = {
      isWorking: (session: SessionSummary) => session.id === "working-bg",
      isSnoozed: (session: SessionSummary) => session.id === "snoozed-later",
      sortActive: (a: SessionSummary, b: SessionSummary) =>
        (a.id === "active-urgent" ? 0 : 1) - (b.id === "active-urgent" ? 0 : 1),
    };
    expect(
      shape(
        buildGlobalSessionSections(
          mixed,
          { groupBy: [], sort: "newest" },
          () => "idle",
          settled,
          undefined,
          options,
        ),
      ),
    ).toEqual([
      ["pinned", ["pin"]],
      ["working", ["working-bg"]],
      ["", ["active-urgent", "active-idle"]],
      ["reminders", ["snoozed-later"]],
      ["settled", ["settled-old"]],
    ]);

    expect(
      shape(
        buildGlobalSessionSections(
          mixed,
          { groupBy: ["project"], sort: "newest" },
          () => "idle",
          settled,
          undefined,
          options,
        ),
      ),
    ).toEqual([
      ["pinned", ["pin"]],
      ["g:/b", ["active-urgent", "working-bg"]],
      ["g:/a", ["active-idle"]],
      ["reminders", ["snoozed-later"]],
      ["settled", ["settled-old"]],
    ]);
  });

  it("keeps live work first in both sort orders, with or without the Working section", () => {
    const states: Record<string, string> = { ask: "input", done: "done", run: "working" };
    const rank = ["ask", "done", "run"];
    const rows = [
      row("new", "G:/a", 9),
      row("run", "G:/b", 8),
      row("old", "G:/a", 3),
      row("done", "G:/a", 2),
      row("ask", "G:/b", 1),
    ];
    const build = (view: Partial<GlobalSessionListView>) =>
      shape(
        buildGlobalSessionSections(
          rows,
          { groupBy: [], sort: "newest", ...view },
          (session) => states[session.id] ?? "idle",
          undefined,
          undefined,
          {
            isWorking: (session) => session.id === "run",
            sortActive: (a, b) => (rank.indexOf(a.id) + 1 || 9) - (rank.indexOf(b.id) + 1 || 9),
            now: 10,
          },
        ),
      );
    expect(build({})).toEqual([
      ["current", ["ask", "done"]],
      ["working", ["run"]],
      ["", ["new", "old"]],
    ]);
    expect(build({ sort: "oldest", inlineWorking: true })).toEqual([
      ["current", ["ask", "done", "run"]],
      ["", ["old", "new"]],
    ]);
    expect(build({ sort: "oldest", groupBy: ["project"] })).toEqual([
      ["g:/b", ["ask", "run"]],
      ["g:/a", ["done", "old", "new"]],
    ]);
  });

  it("filters rows by project scope and keeps everything when scope is empty", () => {
    expect(filterSessionsByProjectScope(sessions, new Set()).map((s) => s.id)).toEqual(
      sessions.map((s) => s.id),
    );
    expect(
      filterSessionsByProjectScope(sessions, new Set(["g:/b", PROJECTLESS_GROUP_KEY])).map(
        (s) => s.id,
      ),
    ).toEqual(["scratch", "pinned-old", "b1"]);
  });
});

describe("catalog totals", () => {
  it("adds unloaded projects, orders by catalog activity and reports full counts", () => {
    const sections = buildGlobalSessionSections(
      sessions,
      { groupBy: ["project"], sort: "newest" },
      () => "idle",
      settled,
      {
        projects: [
          { key: "g:/c", cwd: "G:/c", count: 40, latestActivityAt: 100 },
          { key: "g:/a", cwd: "G:/a", count: 12, latestActivityAt: 8 },
        ],
        settledCount: 900,
      },
    );
    expect(
      sections.map((section) => [
        section.kind === "group" ? section.key : section.kind,
        "total" in section ? section.total : section.sessions.length,
      ]),
    ).toEqual([
      ["pinned", 2],
      ["g:/c", 40],
      ["g:/a", 12],
      ["g:/b", 1],
      ["~", 1],
      ["settled", 900],
    ]);
  });

  it("orders state groups by actionable priority so Idle never buries active or draft rows", () => {
    const stateById: Record<string, string> = {
      "newest-idle": "idle",
      "older-draft": "draft",
      "older-done": "done",
      "older-working": "working",
      "older-stopped": "stopped",
      "older-failed": "failed",
      "older-input": "input",
    };
    const rows = [
      row("newest-idle", "G:/a", 100),
      row("older-stopped", "G:/a", 90),
      row("older-draft", "G:/a", 80),
      row("older-done", "G:/a", 70),
      row("older-working", "G:/a", 60),
      row("older-failed", "G:/a", 50),
      row("older-input", "G:/a", 40),
    ];
    const sections = buildGlobalSessionSections(
      rows,
      { groupBy: ["state"], sort: "newest" },
      (session) => stateById[session.id] ?? "idle",
    );
    expect(
      sections.map((section) => (section.kind === "group" ? section.key : section.kind)),
    ).toEqual(["input", "working", "failed", "done", "draft", "stopped", "idle"]);
  });

  it("never folds status rows whose headers are hidden, but keeps the Settled shelf", () => {
    const view = { groupBy: ["state"], sort: "newest", hideStateHeaders: true } as const;
    const built = buildGlobalSessionSections(sessions, view, () => "idle", settled);
    expect(
      visibleGlobalSections(built, view, () => true, false).map(({ section, shown }) => [
        section.kind,
        shown.length,
      ]),
    ).toEqual([
      ["pinned", 2],
      ["group", 4],
      ["settled", 0],
    ]);
    expect(parseGlobalSessionListPrefs(JSON.stringify({ view })).view).toEqual(view);
  });

  it("splits days at local midnight and keeps current work above them", () => {
    const at = (day: number, hour: number, minute = 0) =>
      new Date(2026, 11, day, hour, minute).getTime();
    const states: Record<string, string> = {
      "old-working": "working",
      "new-failed": "failed",
      "old-failed": "failed",
      "today-done": "done",
    };
    const rows = [
      row("today-done", "G:/a", at(27, 9)),
      row("today-first", "G:/a", at(27, 0)),
      row("yesterday-last", "G:/a", at(26, 23, 59)),
      row("new-failed", "G:/a", at(26, 12)),
      row("yesterday-first", "G:/a", at(26, 0)),
      row("older", "G:/a", at(25, 23, 59)),
      row("old-failed", "G:/a", at(10, 12)),
      row("old-working", "G:/a", at(9, 12)),
    ];
    const build = (sort: "newest" | "oldest") =>
      buildGlobalSessionSections(
        rows,
        { groupBy: ["date"], sort },
        (session) => states[session.id] ?? "idle",
        undefined,
        undefined,
        { now: at(27, 10) },
      );
    expect(shape(build("newest"))).toEqual([
      ["current", ["new-failed", "old-working"]],
      ["today", ["today-done", "today-first"]],
      ["yesterday", ["yesterday-last", "yesterday-first"]],
      ["older", ["older", "old-failed"]],
    ]);
    expect(build("oldest").map((section) => section.kind === "group" && section.key)).toEqual([
      "current",
      "older",
      "yesterday",
      "today",
    ]);
    // Days have no header, so their rows can never be folded away.
    const folded = visibleGlobalSections(
      build("newest"),
      { groupBy: ["date"], sort: "newest" },
      () => true,
      false,
    );
    expect(folded.map(({ shown }) => shown.length)).toEqual([2, 2, 2, 2]);
  });

  it("combines groupings: the first makes the sections, the others order their rows", () => {
    const now = new Date(2026, 11, 27, 12).getTime();
    const day = 24 * 60 * 60 * 1000;
    const states: Record<string, string> = { "a-done": "done", "a-working": "working" };
    const rows = [
      row("a-idle", "G:/a", now - 1),
      row("b-idle", "G:/b", now - 2),
      row("a-done", "G:/a", now - 3),
      row("a-working", "G:/a", now - 9 * day),
    ];
    const build = (groupBy: ("project" | "state" | "date")[]) =>
      shape(
        buildGlobalSessionSections(
          rows,
          { groupBy, sort: "newest" },
          (session) => states[session.id] ?? "idle",
          undefined,
          undefined,
          { now },
        ),
      ).map(([, ids]) => ids);
    expect(build(["project", "state"])).toEqual([["a-working", "a-done", "a-idle"], ["b-idle"]]);
    expect(build(["project", "date"])).toEqual([["a-working", "a-idle", "a-done"], ["b-idle"]]);
    expect(build(["state", "date"])).toEqual([["a-working"], ["a-done"], ["a-idle", "b-idle"]]);
  });

  it("reads saved groupings in their fixed order and drops unknown ones", () => {
    const view = { groupBy: ["date", "color", "project"], sort: "newest" };
    expect(parseGlobalSessionListPrefs(JSON.stringify({ view })).view.groupBy).toEqual([
      "project",
      "date",
    ]);
  });
});

describe("globalSessionQuerySince", () => {
  it("rounds windows down to the hour and leaves All time unbounded", () => {
    const now = Date.UTC(2026, 10, 28, 15, 42, 10);
    expect(globalSessionQuerySince("all", now)).toBeUndefined();
    expect(globalSessionQuerySince("7d", now)).toBe(Date.UTC(2026, 10, 21, 15));
    expect(globalSessionQuerySince("7d", now + 60_000)).toBe(globalSessionQuerySince("7d", now));
    expect(globalSessionQuerySince("today", now)).toBeLessThanOrEqual(now);
  });
});

describe("parseGlobalSessionListPrefs", () => {
  it("defaults to Inbox (no grouping) and drops unknown values", () => {
    expect(parseGlobalSessionListPrefs("null")).toEqual(DEFAULT_GLOBAL_SESSION_LIST_PREFS);
    expect(DEFAULT_GLOBAL_SESSION_LIST_PREFS).toEqual({
      view: { groupBy: [], sort: "newest" },
      collapsed: [],
      scopedProjects: [],
    });
    expect(
      parseGlobalSessionListPrefs(
        JSON.stringify({
          view: { groupBy: ["state"], sort: "oldest", inlineWorking: true },
          collapsed: ["pinned", 3],
          scopedProjects: ["g:/a", "g:/a", 42],
        }),
      ),
    ).toEqual({
      view: { groupBy: ["state"], sort: "oldest", inlineWorking: true },
      collapsed: ["pinned"],
      scopedProjects: ["g:/a"],
    });
  });
});
