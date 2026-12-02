import { beforeEach, describe, expect, it } from "vitest";
import {
  buildRecentSessions,
  formatRelative,
  liveSessionInfos,
  loadRecentSessionsPrefs,
  sameLiveSessionInfos,
  withProjectlessKey,
  saveRecentSessionsPrefs,
  type LiveSessionInfo,
  type StoredSessionRow,
} from "./recentSessions";
import { newSession, type Session } from "./session";

const NOW = 10_000_000_000;
const REMOTE = "remote://env-1/home/me/app";

function stored(
  id: string,
  updatedAt: number,
  patch: Partial<StoredSessionRow> = {},
): StoredSessionRow {
  return {
    id,
    cwd: "/work/a",
    title: `claude · ${id}`,
    harness: "claude",
    model: "sonnet",
    updatedAt,
    ...patch,
  };
}

function live(id: string, patch: Partial<LiveSessionInfo> = {}): LiveSessionInfo {
  return {
    id,
    cwd: "/work/a",
    title: id,
    harness: "claude",
    model: "sonnet",
    activityAt: 0,
    ...patch,
  };
}

function build(rows: StoredSessionRow[], liveInfos: LiveSessionInfo[] = [], limit = 10) {
  return buildRecentSessions({
    stored: rows,
    live: liveInfos,
    projectKeys: new Set(["/work/a", "/work/b", REMOTE]),
    limit,
    now: NOW,
  });
}

describe("buildRecentSessions", () => {
  it.each(["stopped", "usage-limited"] as const)(
    "shows a saved %s status before opening the transcript",
    (issue) => {
      const rows = [stored("saved", 100, { issue })];
      expect(build(rows)[0].status).toBe(issue);
      expect(build(rows, [live("saved", { status: "working" })])[0].status).toBe("working");
    },
  );
  it("shows saved interruption until a complete live transcript or active turn supersedes it", () => {
    const rows = [stored("cut", 100, { interrupted: true })];
    expect(build(rows)[0].status).toBe("interrupted");
    expect(build(rows, [live("cut", { interruptionKnown: false })])[0].status).toBe("interrupted");
    expect(build(rows, [live("cut", { interruptionKnown: true })])[0].status).toBeUndefined();
    expect(build(rows, [live("cut", { status: "working" })])[0].status).toBe("working");
  });
  it("preserves Host management from stored and live rows without changing recency or pins", () => {
    const management = {
      assistant: true as const,
      jobId: "job-one",
      managedAt: 1,
    };
    const rows = build(
      [stored("saved", 200, { managedBy: management, pinned: true })],
      [
        live("remote", {
          cwd: REMOTE,
          status: "working",
          managedBy: management,
        }),
      ],
    );
    expect(rows.find((row) => row.id === "saved")).toMatchObject({
      id: "saved",
      pinned: true,
      managedBy: management,
    });
    expect(rows.find((row) => row.id === "remote")?.managedBy).toEqual(management);
    expect(sameLiveSessionInfos([live("one")], [live("one", { managedBy: management })])).toBe(
      false,
    );
  });
  it("preserves completion recency after the Done badge is read", () => {
    const rows = [stored("finished", 100), stored("other", 200)];
    const info = live("finished", { activityAt: 300, status: "done" });
    const unread = build(rows, [info]);
    const read = build(rows, [{ ...info, status: undefined }]);
    expect(unread.map((row) => row.id)).toEqual(["finished", "other"]);
    expect(read.map((row) => row.id)).toEqual(["finished", "other"]);
    expect(read[0].updatedAt).toBe(300);
  });

  it("orders by last activity and strips the harness prefix from titles", () => {
    const rows = build([stored("old", 10), stored("new", 30), stored("mid", 20)]);
    expect(rows.map((row) => row.id)).toEqual(["new", "mid", "old"]);
    expect(rows[0].title).toBe("new");
  });

  it("orders recent sessions by activity regardless of project pins", () => {
    const rows = build(
      [
        stored("p-old", 1, { pinned: true }),
        stored("p-new", 5, { pinned: true }),
        stored("a", 40),
        stored("b", 30),
        stored("c", 20),
      ],
      [],
      3,
    );
    expect(rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
  });

  it("caps the list even when pinned sessions exceed the limit", () => {
    const rows = build(
      Array.from({ length: 15 }, (_, i) => stored(`p-${i}`, i, { pinned: true })),
      [],
      5,
    );
    expect(rows.map((row) => row.id)).toEqual(["p-14", "p-13", "p-12", "p-11", "p-10"]);
  });

  it("leaves out sessions of projects that are not on the rail", () => {
    const rows = build([stored("in", 2), stored("out", 3, { cwd: "/elsewhere" })]);
    expect(rows.map((row) => row.id)).toEqual(["in"]);
  });

  it("includes projectless sessions without making them pinnable", () => {
    const rows = build([stored("blank", 9, { cwd: "~" }), stored("out", 3, { cwd: "/elsewhere" })]);
    expect(rows.map((row) => row.id)).toEqual(["blank"]);
    expect(rows[0]).toMatchObject({ cwd: "~", pinnable: false, remote: false });
    const running = build([], [live("fresh", { cwd: "~", status: "working" })]);
    expect(running.map((row) => row.id)).toEqual(["fresh"]);
    expect(build([], [live("idle", { cwd: "~", activityAt: 5 })])).toEqual([]);
  });

  it("lets the all-sessions list admit projectless sessions only on top of the rail projects", () => {
    const keys = withProjectlessKey(["/work/a"]);
    expect(keys.has("~")).toBe(true);
    expect(keys.has("/work/a")).toBe(true);
    expect(keys.has("/work/b")).toBe(false);
  });

  it("overlays live status and bumps a running session to the top", () => {
    const rows = build(
      [stored("busy", 5), stored("other", 50)],
      [live("busy", { status: "working", title: "Renamed" })],
    );
    expect(rows.map((row) => row.id)).toEqual(["busy", "other"]);
    expect(rows[0]).toMatchObject({
      status: "working",
      title: "Renamed",
      updatedAt: NOW,
    });
  });

  it("adds remote sessions the store does not hold, but not idle local ones", () => {
    const rows = build(
      [stored("saved", 50)],
      [
        live("remote", { cwd: REMOTE, activityAt: 70 }),
        live("idle-local", { activityAt: 90 }),
        live("fresh-local", { status: "working" }),
      ],
    );
    expect(rows.map((row) => row.id)).toEqual(["fresh-local", "remote", "saved"]);
    expect(rows.find((row) => row.id === "remote")).toMatchObject({
      remote: true,
      pinnable: false,
      updatedAt: 70,
    });
    expect(rows.find((row) => row.id === "saved")?.pinnable).toBe(true);
  });
});

describe("liveSessionInfos", () => {
  it("shows an adopted turn as working despite a transcript conflict", () => {
    const session = newSession("claude", "/work/a");
    session.blocks = [{ id: "u1", role: "user", text: "go" }];
    session.continuingElsewhere = true;
    expect(liveSessionInfos([session])[0].status).toBe("working");
    session.continuingElsewhere = undefined;
    expect(liveSessionInfos([session])[0].status).toBeUndefined();
  });

  function chat(patch: Partial<Session> = {}): Session {
    const session = newSession("claude", "/work/a");
    return {
      ...session,
      blocks: [{ id: "u1", role: "user", text: "hi", startedAt: 100, durationMs: 50 }],
      ...patch,
    };
  }

  it("skips blank chats, drafts, internal workers and inbox asks", () => {
    const sessions = [
      chat({ id: "blank", blocks: [] }),
      chat({
        id: "draft",
        blocks: [{ id: "u", role: "user", text: "x", draft: true }],
      }),
      chat({ id: "worker", orchestrationLeadId: "lead" }),
      chat({ id: "kept" }),
    ];
    expect(liveSessionInfos(sessions).map((info) => info.id)).toEqual(["kept"]);
  });

  it("reports working, needs-input and unseen-finished states", () => {
    const infos = liveSessionInfos(
      [
        chat({ id: "working", busy: true }),
        chat({
          id: "asking",
          blocks: [
            { id: "u1", role: "user", text: "hi" },
            { id: "a", role: "approval", text: "", approval: { requestId: 1 } },
          ],
        }),
        chat({ id: "done" }),
        chat({ id: "idle" }),
      ],
      new Set(["done"]),
    );
    expect(infos.map((info) => info.status)).toEqual(["working", "input", "done", undefined]);
    expect(infos[3].activityAt).toBe(150);
  });

  it("compares by value", () => {
    expect(sameLiveSessionInfos([live("a")], [live("a")])).toBe(true);
    expect(sameLiveSessionInfos([live("a")], [live("a", { status: "done" })])).toBe(false);
  });
});

describe("recent sessions preferences", () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
      },
      configurable: true,
    });
  });

  it("defaults to the last 3, expanded", () => {
    expect(loadRecentSessionsPrefs()).toEqual({ collapsed: false, count: 3 });
  });

  it("round-trips and ignores a count that is not offered", () => {
    saveRecentSessionsPrefs({ collapsed: false, count: 3 });
    expect(loadRecentSessionsPrefs()).toEqual({ collapsed: false, count: 3 });
    saveRecentSessionsPrefs({ collapsed: true, count: 20 });
    expect(loadRecentSessionsPrefs()).toEqual({ collapsed: true, count: 20 });
    localStorage.setItem("bycoda.lastSessions", JSON.stringify({ collapsed: false, count: 7 }));
    expect(loadRecentSessionsPrefs().count).toBe(3);
  });
});

describe("formatRelative", () => {
  it("is compact", () => {
    expect(formatRelative(NOW - 5_000, NOW)).toBe("now");
    expect(formatRelative(NOW - 5 * 60_000, NOW)).toBe("5m");
    expect(formatRelative(NOW - 3 * 3_600_000, NOW)).toBe("3h");
    expect(formatRelative(NOW - 2 * 86_400_000, NOW)).toBe("2d");
    expect(formatRelative(0, NOW)).toBe("");
  });
});
