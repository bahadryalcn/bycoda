import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import type { HostSessionSummary } from "../../features/connections/model/protocol";
import { projectLinks } from "../../features/projects/model/projectRepositories";
import { pathKey } from "../../shared/lib/paths";
import {
  copySessionKey,
  copySessions,
  isCopyRow,
  localProjectCopy,
  mergeCopyRows,
  otherProjectCopies,
} from "./linkedCopySessions";
import type { SessionListRow } from "./sessionListWindow";

const PC = "G:\\Projects\\clinic";
const MAC = "remote://mac-env/Users/me/clinic";
const links = projectLinks([PC, MAC], {
  [pathKey(PC)]: "github.com/owner/clinic",
  [pathKey(MAC)]: "github.com/owner/clinic",
});

const local = (id: string, at: number, extra: Partial<SessionSummary> = {}) =>
  ({ id, cwd: PC, title: id, updatedAt: at, createdAt: at, ...extra }) as SessionSummary;
const hosted = (id: string, at: number, extra: Partial<HostSessionSummary> = {}) =>
  ({ id, title: id, updatedAt: at, status: "idle", ...extra }) as HostSessionSummary;
const listed = (session: HostSessionSummary, fresh = true): RemoteRailSession => ({
  project: MAC,
  session,
  fresh,
});
const loose = (session: SessionSummary): SessionListRow => ({
  kind: "session",
  key: `session:${session.id}`,
  session,
  section: "ungrouped",
  depth: 0,
});

describe("otherProjectCopies", () => {
  it("names the other machine's copy of the open project", () => {
    expect(otherProjectCopies(links, PC, () => false)).toEqual([MAC]);
    expect(otherProjectCopies(links, MAC, () => false)).toEqual([PC]);
    expect(localProjectCopy(otherProjectCopies(links, MAC, () => false))).toBe(PC);
  });

  it("leaves out locked copies, unlinked projects and the no-project view", () => {
    expect(otherProjectCopies(links, PC, (path) => path === MAC)).toEqual([]);
    expect(otherProjectCopies(links, "G:\\Projects\\other", () => false)).toEqual([]);
    expect(otherProjectCopies(links, "~", () => false)).toEqual([]);
  });
});

describe("copySessions", () => {
  it("takes a remote copy's conversations from its machine's list, newest first", () => {
    const result = copySessions(
      [MAC],
      [
        listed(hosted("old", 1)),
        listed(hosted("new", 9)),
        listed(hosted("draft", 5, { draft: true })),
        { project: "remote://mac-env/Users/me/other", session: hosted("elsewhere", 7) },
      ],
      [],
    );
    expect(result.sessions.map((session) => [session.id, session.cwd])).toEqual([
      ["new", MAC],
      ["old", MAC],
    ]);
    expect(result.stale.size).toBe(0);
  });

  it("marks a copy whose machine has not answered as stale", () => {
    const result = copySessions([MAC], [listed(hosted("cached", 1), false)], []);
    expect(result.stale.has(pathKey(MAC))).toBe(true);
  });

  it("carries the other machine's working, input and unsent-draft state onto its rows", () => {
    const result = copySessions(
      [MAC],
      [
        listed(hosted("working", 4, { status: "running" })),
        listed(hosted("asking", 3, { status: "running", needsInput: true })),
        listed(hosted("typed", 2, { unsentDraft: true })),
        listed(hosted("cached", 1, { status: "running" }), false),
      ],
      [],
    );
    expect([...result.busy]).toEqual(["working"]);
    expect([...result.needsInput]).toEqual(["asking"]);
    expect(result.sessions.find((session) => session.id === "typed")?.unsentDraft).toBe(true);
    expect(result.sessions.find((session) => session.id === "working")?.unsentDraft).toBe(
      undefined,
    );
  });

  it("takes this computer's copy from the local store only", () => {
    const result = copySessions(
      [PC],
      [listed(hosted("remote", 9))],
      [
        local("mine", 3),
        local("crew-member", 4, { orchestrationLeadId: "lead" }),
        local("unsent", 5, { draft: true }),
        local("other", 6, { cwd: "G:\\Projects\\other" }),
      ],
    );
    expect(result.sessions.map((session) => session.id)).toEqual(["mine"]);
  });
});

describe("mergeCopyRows", () => {
  it("returns the list untouched when no copy has sessions", () => {
    const rows = [loose(local("a", 5))];
    expect(mergeCopyRows(rows, [])).toBe(rows);
  });

  it("places copy rows among the loose rows by recency", () => {
    const copies = copySessions([MAC], [listed(hosted("m7", 7)), listed(hosted("m3", 3))], []);
    const merged = mergeCopyRows([loose(local("a", 10)), loose(local("b", 5))], copies.sessions);
    expect(merged.map((row) => (row.kind === "session" ? row.session.id : row.kind))).toEqual([
      "a",
      "m7",
      "b",
      "m3",
    ]);
    expect(merged.filter(isCopyRow).map((row) => row.key)).toEqual([
      copySessionKey({ cwd: MAC, id: "m7" }),
      copySessionKey({ cwd: MAC, id: "m3" }),
    ]);
  });

  it("keeps pins and folders of the open copy above and the settled shelf below", () => {
    const pinned: SessionListRow = {
      kind: "session",
      key: "session:p",
      session: local("p", 1, { pinned: true }),
      section: "pinned",
      depth: 1,
      groupSection: "pinned",
    };
    const shelf = {
      kind: "group",
      key: "group:settled",
      entry: { kind: "settled", collapsed: true, sessions: [] },
    } as unknown as SessionListRow;
    const copies = copySessions([MAC], [listed(hosted("m", 99))], []).sessions;
    expect(mergeCopyRows([pinned, shelf], copies).map((row) => row.key)).toEqual([
      "session:p",
      copySessionKey({ cwd: MAC, id: "m" }),
      "group:settled",
    ]);
    expect(
      mergeCopyRows([pinned, loose(local("a", 5)), shelf], copies).map((row) => row.key),
    ).toEqual(["session:p", copySessionKey({ cwd: MAC, id: "m" }), "session:a", "group:settled"]);
  });

  const pinnedGroup = (sessions: SessionSummary[], collapsed = false): SessionListRow => ({
    kind: "group",
    key: "group:pinned",
    entry: { kind: "pinned", collapsed, sessions, folders: [] },
  });
  const pinnedRow = (session: SessionSummary): SessionListRow => ({
    kind: "session",
    key: `session:${session.id}`,
    session,
    section: "pinned",
    depth: 0,
    groupSection: "pinned",
  });
  const keysAndSections = (rows: SessionListRow[]) =>
    rows.map((row) => [row.key, row.kind === "session" ? row.groupSection : undefined]);

  it("joins a copy's pinned session to the open copy's Pinned block", () => {
    const own = local("p", 1, { pinned: true });
    const copies = copySessions(
      [MAC],
      [listed(hosted("mp", 50, { pinned: true })), listed(hosted("m", 99))],
      [],
    ).sessions;
    const merged = mergeCopyRows(
      [pinnedGroup([own]), pinnedRow(own), loose(local("a", 5))],
      copies,
    );
    expect(keysAndSections(merged)).toEqual([
      ["group:pinned", undefined],
      ["session:p", "pinned"],
      [copySessionKey({ cwd: MAC, id: "mp" }), "pinned"],
      [copySessionKey({ cwd: MAC, id: "m" }), undefined],
      ["session:a", undefined],
    ]);
    const header = merged[0];
    expect(header.kind === "group" ? header.entry.sessions.map((s) => s.id) : []).toEqual([
      "p",
      "mp",
    ]);
    expect(isCopyRow(merged[2])).toBe(true);
  });

  it("opens a Pinned block for a copy's pin when the open copy has none", () => {
    const copies = copySessions([MAC], [listed(hosted("mp", 1, { pinned: true }))], []).sessions;
    expect(keysAndSections(mergeCopyRows([loose(local("a", 5))], copies))).toEqual([
      ["group:pinned", undefined],
      [copySessionKey({ cwd: MAC, id: "mp" }), "pinned"],
      ["session:a", undefined],
    ]);
    // A collapsed block keeps its header only, unless a search expands it.
    const collapsed = { collapsed: true, expandCollapsed: false };
    expect(mergeCopyRows([loose(local("a", 5))], copies, collapsed).map((row) => row.key)).toEqual([
      "group:pinned",
      "session:a",
    ]);
    expect(
      mergeCopyRows([loose(local("a", 5))], copies, { collapsed: true, expandCollapsed: true }).map(
        (row) => row.key,
      ),
    ).toEqual(["group:pinned", copySessionKey({ cwd: MAC, id: "mp" }), "session:a"]);
  });
});
