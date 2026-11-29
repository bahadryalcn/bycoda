import { afterEach, expect, it, vi } from "vitest";
import { fork } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { DesktopSessions } from "./desktopSessions";
import { DesktopLive } from "./desktopLive";
import { AsyncHostNotes } from "../host-notes-async";

vi.mock("node:child_process", { spy: true });

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), "bycoda-desktop-owner-")),
    path = join(folder, "desktop.db");
  const db = new DatabaseSync(path);
  db.exec(
    `CREATE TABLE sessions(id TEXT PRIMARY KEY,cwd TEXT NOT NULL,harness TEXT NOT NULL,model TEXT,model_settings TEXT,runtime_mode TEXT,title TEXT,provider_session_id TEXT,blocks_json TEXT NOT NULL,created_at INTEGER,updated_at INTEGER,is_draft INTEGER DEFAULT 0,has_user_message INTEGER DEFAULT 1,inbox_ask INTEGER DEFAULT 0); CREATE TABLE in_flight_sessions(session_id TEXT PRIMARY KEY);`,
  );
  const insert = db.prepare(
    "INSERT INTO sessions(id,cwd,harness,model_settings,runtime_mode,title,blocks_json,created_at,updated_at,is_draft,inbox_ask) VALUES(?,?,?,'{}','supervised',?,'[]',1,1,?,?)",
  );
  for (const [id, cwd, provider, draft, ask] of [
    ["visible", folder, "codex", 0, 0],
    ["draft", folder, "codex", 1, 0],
    ["internal", folder, "codex", 0, 1],
    ["other-provider", folder, "claude", 0, 0],
    ["other-project", `${folder}/elsewhere`, "codex", 0, 0],
  ] as const)
    insert.run(id, cwd, provider, id, draft, ask);
  const paths = [path];
  const live = new DesktopLive(),
    desktop = new DesktopSessions(() => paths, process.platform, live);
  cleanup.push(async () => {
    await desktop.closeAsync();
    db.close();
    const target = resolve(folder);
    if (
      dirname(target) !== resolve(tmpdir()) ||
      !basename(target).startsWith("bycoda-desktop-owner-")
    )
      throw new Error("Unexpected owned fixture directory");
    rmSync(target, { recursive: true, force: true });
  });
  return { db, live, desktop, cwd: folder, path, paths };
}

it("filters in the read worker and reapplies current heartbeat authority without opening a main-thread connection", async () => {
  const { db, live, desktop, cwd } = fixture();
  const first = await desktop.listSnapshotAsync(cwd, "P", ["codex"]);
  expect(first.sessions.map((session) => session.id)).toEqual(["visible"]);
  expect(desktop.opened).toBe(0);
  const reader = (desktop as unknown as { metadataReader: AsyncHostNotes }).metadataReader;
  const metadata = await reader.desktopList(cwd, "P", ["codex"], process.platform);
  const unchanged = await reader.desktopList(
    cwd,
    "P",
    ["codex"],
    process.platform,
    metadata.fingerprint,
  );
  expect("unchanged" in unchanged && unchanged.unchanged).toBe(true);
  expect(Object.hasOwn(unchanged, "sessions")).toBe(false);
  expect(Object.hasOwn(unchanged, "stored")).toBe(false);
  expect(await desktop.listSnapshotAsync(cwd, "P", ["codex"])).toBe(first);
  live.beat({ clientId: "window", sessions: [{ id: "visible", busy: true }] });
  const busy = await desktop.listSnapshotAsync(cwd, "P", ["codex"]);
  expect(busy.sessions[0].status).toBe("running");
  expect(busy.fingerprint).not.toBe(first.fingerprint);
  live.beat({ clientId: "window", sessions: [] });
  const idle = await desktop.listSnapshotAsync(cwd, "P", ["codex"]);
  expect(idle.sessions[0].status).toBe("idle");
  db.prepare(
    "UPDATE sessions SET title='unrelated change',updated_at=2 WHERE id='other-project'",
  ).run();
  expect(await desktop.listSnapshotAsync(cwd, "P", ["codex"])).toBe(idle);
  db.prepare("UPDATE sessions SET title='visible change',updated_at=3 WHERE id='visible'").run();
  const changed = await desktop.listSnapshotAsync(cwd, "P", ["codex"]);
  expect(changed.sessions[0].title).toBe("visible change");
  expect(changed.fingerprint).not.toBe(idle.fingerprint);
  expect(desktop.opened).toBe(0);
});

it("reads a project fan-out after a desktop commit in shared worker jobs", async () => {
  const { db, desktop, cwd } = fixture();
  const projects = Array.from({ length: 8 }, (_, index) => `P${index}`);
  await Promise.all(projects.map((id) => desktop.listSnapshotAsync(cwd, id, ["codex"])));
  // Any commit moves the database files, so every project must be checked again.
  db.prepare("UPDATE sessions SET title='visible change',updated_at=2 WHERE id='visible'").run();
  const reader = (desktop as unknown as { metadataReader: AsyncHostNotes }).metadataReader;
  // Each worker job reopens the database and parses its schema, then closes it.
  const jobs = vi.spyOn(reader as unknown as { call: () => unknown }, "call");
  const lists = await Promise.all(
    projects.map((id) => desktop.listSnapshotAsync(cwd, id, ["codex"])),
  );
  expect(lists.map((list) => list.sessions[0]?.title)).toEqual(
    projects.map(() => "visible change"),
  );
  expect(jobs.mock.calls.length).toBeLessThanOrEqual(3);
  expect(desktop.opened).toBe(0);
});

it("lists unsent composer drafts and keeps an interrupted turn across the heartbeat overlay", async () => {
  const { db, live, desktop, cwd } = fixture();
  db.exec(
    "CREATE TABLE composer_drafts(session_id TEXT PRIMARY KEY,draft_json TEXT,updated_at INTEGER)",
  );
  db.prepare("INSERT INTO composer_drafts VALUES('visible','{\"text\":\"half typed\"}',1)").run();
  db.prepare("UPDATE sessions SET blocks_json=?,updated_at=2 WHERE id='visible'").run(
    JSON.stringify([
      { id: "u", role: "user", text: "hello" },
      { id: "n", role: "system", notice: "interrupt", text: "Connection lost." },
    ]),
  );
  const listed = await desktop.listSnapshotAsync(cwd, "P", ["codex"]);
  expect(listed.sessions[0]).toMatchObject({
    id: "visible",
    status: "interrupted",
    unsentDraft: true,
  });
  expect(JSON.stringify(listed)).not.toContain("half typed");
  live.beat({ clientId: "window", sessions: [{ id: "visible", busy: true }] });
  expect((await desktop.listSnapshotAsync(cwd, "P", ["codex"])).sessions[0].status).toBe("running");
  live.beat({ clientId: "window", sessions: [] });
  expect((await desktop.listSnapshotAsync(cwd, "P", ["codex"])).sessions[0].status).toBe(
    "interrupted",
  );
  // Sending or clearing a draft writes only the draft table, never the session row.
  db.prepare("DELETE FROM composer_drafts WHERE session_id='visible'").run();
  expect(
    (await desktop.listSnapshotAsync(cwd, "P", ["codex"])).sessions[0].unsentDraft,
  ).toBeUndefined();
});

it("does not block a main-thread timer and uses a heartbeat arriving during a locked read", async () => {
  const { db, live, desktop, cwd } = fixture();
  await desktop.listSnapshotAsync(cwd, "warm", ["codex"]);
  db.exec("BEGIN EXCLUSIVE");
  db.prepare("UPDATE sessions SET title='committed after lock' WHERE id='visible'").run();
  let completed = false;
  const pending = desktop.listSnapshotAsync(cwd, "cold", ["codex"]).then((value) => {
    completed = true;
    return value;
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(completed).toBe(false);
    live.beat({ clientId: "new-live", sessions: [{ id: "visible", busy: true }] });
  } finally {
    db.exec("COMMIT");
  }
  const value = await pending;
  expect(value.sessions[0].title).toBe("committed after lock");
  expect(value.sessions[0].status).toBe("running");
  expect(desktop.opened).toBe(0);
});

it("reads project cwd through the shared metadata worker with a signal and no fork", async () => {
  const { desktop, cwd } = fixture();
  vi.mocked(fork).mockClear();
  const controller = new AbortController();
  const lookup = desktop.projectCwdAsync("visible", controller.signal);
  const shared = desktop.projectCwdAsync("visible", new AbortController().signal);
  controller.abort();
  await expect(lookup).rejects.toThrow("cancelled");
  await expect(shared).resolves.toBe(cwd);
  await expect(desktop.projectCwdAsync("visible", controller.signal)).rejects.toThrow("cancelled");
  expect(vi.mocked(fork).mock.calls.length).toBe(0);
  expect(desktop.opened).toBe(0);
});

it("bounds a stuck project cwd lookup at 30 seconds with a clear error", async () => {
  vi.useFakeTimers();
  try {
    const { desktop } = fixture();
    vi.spyOn(desktop, "metadataAsync").mockReturnValue(new Promise(() => undefined));
    const lookup = desktop.projectCwdAsync("visible");
    const rejected = expect(lookup).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(29_999);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
  } finally {
    vi.useRealTimers();
  }
});

it("runs stamp, queue metadata, canonical project and complete snapshot reads off the request thread", async () => {
  const { db, live, desktop, cwd } = fixture();
  const blocks = Array.from({ length: 1001 }, (_, index) => ({
    id: `block-${index}`,
    role: "assistant",
    text: String(index),
  }));
  db.prepare("UPDATE sessions SET blocks_json=?,updated_at=7 WHERE id='visible'").run(
    JSON.stringify(blocks),
  );
  expect(await desktop.stampAsync("visible")).toEqual({ updatedAt: 7, running: false });
  expect(await desktop.metadataAsync("visible")).toEqual({ cwd, harness: "codex", running: false });
  expect(await desktop.projectCwdAsync("visible")).toBe(cwd);
  expect(await desktop.metadataAsync("draft")).toBeUndefined();
  expect(await desktop.metadataAsync("internal")).toBeUndefined();
  const snapshot = await desktop.snapshotAsync("visible", "P", `${cwd}/.`);
  expect(snapshot?.session.blocks).toEqual(blocks);
  expect(snapshot?.revision).toBe(7);
  live.beat({ clientId: "window", sessions: [{ id: "visible", busy: true }] });
  expect((await desktop.stampAsync("visible", 60_000))?.running).toBe(true);
  expect((await desktop.metadataAsync("visible"))?.running).toBe(true);
  expect((await desktop.snapshotAsync("visible", "P", cwd))?.session.busy).toBe(true);
  live.beat({ clientId: "window", sessions: [] });
  const idle = await desktop.snapshotAsync("visible", "P", cwd);
  expect(idle?.status).toBe("idle");
  expect(idle?.session.busy).toBeUndefined();
  await expect(desktop.snapshotAsync("visible", "P", `${cwd}/other`)).rejects.toThrow(
    "project changed",
  );
  db.prepare("UPDATE sessions SET blocks_json='invalid' WHERE id='visible'").run();
  expect(await desktop.snapshotAsync("visible", "P", cwd)).toBeUndefined();
  expect(desktop.opened).toBe(0);
});

it("preserves earliest-copy ownership and fresh heartbeat authority across async readers", async () => {
  const { db, desktop, path, paths, cwd, live } = fixture();
  const mirror = join(cwd, "mirror.db");
  copyFileSync(path, mirror);
  const other = new DatabaseSync(mirror);
  try {
    other
      .prepare(
        "UPDATE sessions SET created_at=2,updated_at=100,title='newer mirror' WHERE id='visible'",
      )
      .run();
    other.prepare("INSERT INTO in_flight_sessions VALUES('visible')").run();
  } finally {
    other.close();
  }
  paths.unshift(mirror);
  expect(await desktop.stampAsync("visible")).toEqual({ updatedAt: 1, running: true });
  expect((await desktop.snapshotAsync("visible", "P", cwd))?.session.title).toBe("visible");
  live.beat({ clientId: "owner", sessions: [] });
  expect((await desktop.stampAsync("visible", 60_000))?.running).toBe(false);
  expect((await desktop.metadataAsync("visible"))?.running).toBe(false);
  expect((await desktop.snapshotAsync("visible", "P", cwd))?.status).toBe("idle");
  db.prepare("UPDATE sessions SET title='owner change',updated_at=3 WHERE id='visible'").run();
  expect((await desktop.stampAsync("visible"))?.updatedAt).toBe(3);
  expect((await desktop.snapshotAsync("visible", "P", cwd))?.session.title).toBe("owner change");
  expect(desktop.opened).toBe(0);
});

it("keeps timers responsive through locked stamp, metadata and snapshot reads and uses the latest heartbeat", async () => {
  const { db, desktop, cwd, live } = fixture();
  await desktop.stampAsync("visible");
  await desktop.snapshotAsync("visible", "P", cwd);
  db.exec("BEGIN EXCLUSIVE");
  db.prepare("UPDATE sessions SET title='after lock',updated_at=4 WHERE id='visible'").run();
  let released = false;
  const release = setTimeout(() => {
    db.exec("COMMIT");
    released = true;
  }, 1500);
  const started = performance.now();
  const pending = Promise.all([
    desktop.stampAsync("visible"),
    desktop.metadataAsync("visible"),
    desktop.snapshotAsync("visible", "P", cwd),
  ]);
  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const timerMs = performance.now() - started;
    expect(timerMs).toBeLessThan(500);
    expect(released).toBe(false);
    live.beat({ clientId: "during-lock", sessions: [{ id: "visible", busy: true }] });
    const [stamp, metadata, snapshot] = await pending;
    expect(stamp).toEqual({ updatedAt: 4, running: true });
    expect(metadata?.running).toBe(true);
    expect(snapshot?.status).toBe("running");
    expect(snapshot?.session.title).toBe("after lock");
    expect(desktop.opened).toBe(0);
    console.info(JSON.stringify({ kind: "desktop async lock", heldMs: 1500, timerMs }));
  } finally {
    clearTimeout(release);
    if (!released) db.exec("ROLLBACK");
    await pending.catch(() => {});
  }
});

it("coalesces raw stamp reads and rejects completions from a closed generation", async () => {
  const { desktop } = fixture();
  let release!: (value: { createdAt: number; updatedAt: number; stored: boolean }[]) => void;
  const result = new Promise<{ createdAt: number; updatedAt: number; stored: boolean }[]>(
    (resolve) => {
      release = resolve;
    },
  );
  const read = vi.spyOn(AsyncHostNotes.prototype, "desktopStampRows").mockReturnValue(result);
  try {
    const first = desktop.stampAsync("visible"),
      second = desktop.stampAsync("visible");
    expect(read).toHaveBeenCalledTimes(1);
    await desktop.closeAsync();
    release([{ createdAt: 1, updatedAt: 2, stored: false }]);
    await expect(first).rejects.toThrow("reader closed");
    await expect(second).rejects.toThrow("reader closed");
  } finally {
    read.mockRestore();
  }
});

it("reads stable native locators in the worker without initializing identity or changing rows", async () => {
  const { db, desktop } = fixture();
  expect(await desktop.localSessionReferenceAsync("visible")).toBeUndefined();
  expect(
    db.prepare("SELECT name FROM sqlite_master WHERE name='native_authority_identity'").get(),
  ).toBeUndefined();
  db.exec(
    "CREATE TABLE native_authority_identity(id INTEGER PRIMARY KEY, source_store_id TEXT, source_profile_id TEXT); INSERT INTO native_authority_identity VALUES(1,'store-one','profile-one')",
  );
  const expected = {
    kind: "native",
    sourceStoreId: "store-one",
    sourceProfileId: "profile-one",
    sessionId: "visible",
  };
  expect(await desktop.localSessionReferenceAsync("visible")).toEqual(expected);
  db.prepare("UPDATE sessions SET title='renamed' WHERE id='visible'").run();
  await desktop.closeAsync();
  expect(await desktop.localSessionReferenceAsync("visible")).toEqual(expected);
  expect(await desktop.localSessionReferenceAsync("missing")).toBeUndefined();
  expect(desktop.opened).toBe(0);
});

it("does not advertise Native links while ownership is unavailable or transferred", async () => {
  const { db, desktop } = fixture();
  db.exec(
    "CREATE TABLE native_authority_identity(id INTEGER PRIMARY KEY, source_store_id TEXT, source_profile_id TEXT); INSERT INTO native_authority_identity VALUES(1,'store-one','profile-one'); CREATE TABLE native_authority_floor(session_id TEXT PRIMARY KEY, phase TEXT); INSERT INTO native_authority_floor VALUES('visible','NATIVE')",
  );
  expect(await desktop.localSessionReferenceAsync("visible")).toEqual({
    kind: "native",
    sourceStoreId: "store-one",
    sourceProfileId: "profile-one",
    sessionId: "visible",
  });
  for (const phase of ["QUIESCING", "BLOCKED", "HOST", "CACHE", "UNKNOWN"]) {
    db.prepare("UPDATE native_authority_floor SET phase=? WHERE session_id='visible'").run(phase);
    expect(await desktop.localSessionReferenceAsync("visible"), phase).toBeUndefined();
    expect(
      db.prepare("SELECT phase FROM native_authority_floor WHERE session_id='visible'").get()
        ?.phase,
    ).toBe(phase);
  }
  expect(desktop.opened).toBe(0);
});

it("does not substitute another profile when the selected duplicate ID has unavailable authority", async () => {
  const { db, desktop, path, paths } = fixture();
  db.exec(
    "CREATE TABLE native_authority_identity(id INTEGER PRIMARY KEY, source_store_id TEXT, source_profile_id TEXT); INSERT INTO native_authority_identity VALUES(1,'first-store','first-profile'); CREATE TABLE native_authority_floor(session_id TEXT PRIMARY KEY, phase TEXT); INSERT INTO native_authority_floor VALUES('visible','BLOCKED')",
  );
  const secondPath = join(dirname(path), "second-profile.db");
  copyFileSync(path, secondPath);
  const second = new DatabaseSync(secondPath);
  try {
    second.exec(
      "UPDATE sessions SET created_at=2; UPDATE native_authority_identity SET source_store_id='second-store',source_profile_id='second-profile'; UPDATE native_authority_floor SET phase='NATIVE'",
    );
  } finally {
    second.close();
  }
  paths.push(secondPath);
  expect(await desktop.localSessionReferenceAsync("visible")).toBeUndefined();
  expect(desktop.opened).toBe(0);
});

it("serves cancellable stamp reads from the shared point reader instead of a helper process", async () => {
  const { desktop } = fixture();
  const helper = vi.fn(async () => []);
  (
    desktop as unknown as {
      sessionReadProcesses: { read: typeof helper; close: () => Promise<void> };
    }
  ).sessionReadProcesses = { read: helper, close: async () => undefined };
  const read = vi.spyOn(AsyncHostNotes.prototype, "desktopStampRows");
  try {
    const controller = new AbortController();
    const [first, second] = await Promise.all([
      desktop.stampAsync("visible", 0, controller.signal),
      desktop.stampAsync("visible", 0, controller.signal),
    ]);
    expect(first).toEqual({ updatedAt: 1, running: false });
    expect(second).toEqual(first);
    expect(read).toHaveBeenCalledTimes(1);
    // The cache serves a poller within its max age, cancellable or not.
    expect(await desktop.stampAsync("visible", 60_000, controller.signal)).toEqual(first);
    expect(await desktop.stampAsync("visible", 60_000)).toEqual(first);
    expect(read).toHaveBeenCalledTimes(1);
    // An aborted caller stops waiting; nothing forks a helper for a stamp.
    controller.abort();
    await expect(desktop.stampAsync("visible", 0, controller.signal)).rejects.toThrow(
      "cancelled before completion",
    );
    expect(helper).not.toHaveBeenCalled();
    expect(desktop.opened).toBe(0);
  } finally {
    read.mockRestore();
  }
});

it("matches the worker's database fingerprint without a sync stat on the event loop", async () => {
  const { db, desktop, paths } = fixture();
  const before = await desktop.fingerprintAsync();
  expect(before).toBe(desktop.fingerprint());
  expect(before.split("|")).toHaveLength(paths.length * 2);
  db.exec("INSERT INTO sessions(id,cwd,harness,blocks_json) VALUES('later','/x','codex','[]')");
  const after = await desktop.fingerprintAsync();
  expect(after).not.toBe(before);
  expect(after).toBe(desktop.fingerprint());
});

it("reopens the database after bounded waits for SQLite IOERR_TRUNCATE", () => {
  const { path, cwd } = fixture();
  let attempts = 0;
  const pause = vi.fn();
  const desktop = new DesktopSessions(
    () => [path],
    "win32",
    undefined,
    undefined,
    (file, options) => {
      if (++attempts < 3) throw Object.assign(new Error("disk I/O error"), { errcode: 1546 });
      return new DatabaseSync(file, options);
    },
    pause,
  );
  try {
    expect(desktop.readMetadataList(cwd, "P", ["codex"]).sessions.map((s) => s.id)).toContain(
      "visible",
    );
    expect(pause.mock.calls).toEqual([[50], [100]]);
  } finally {
    desktop.close();
  }
});

it.each([
  { code: 1546, attempts: 5, waits: [50, 100, 200, 400] },
  { code: 10, attempts: 2, waits: [] },
])("bounds physical read retries for SQLite error $code", ({ code, attempts, waits }) => {
  const { path, cwd } = fixture();
  const open = vi.fn(() => {
    throw Object.assign(new Error("read failed"), { errcode: code });
  });
  const pause = vi.fn();
  const desktop = new DesktopSessions(() => [path], "win32", undefined, undefined, open, pause);
  try {
    expect(() => desktop.readMetadataList(cwd, "P", ["codex"])).toThrow();
    expect(open).toHaveBeenCalledTimes(attempts);
    expect(pause.mock.calls.map(([delay]) => delay)).toEqual(waits);
  } finally {
    desktop.close();
  }
});
