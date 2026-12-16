import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import type { HostSessionSummary } from "../../features/connections/model/protocol";
import { projectLinks } from "../../features/projects/model/projectRepositories";
import { pathKey } from "../../shared/lib/paths";
import { copySessions, localProjectCopy, otherProjectCopies } from "./linkedCopySessions";

const PC = "G:\\Projects\\shop";
const MAC = "remote://mac-env/Users/me/shop";
const links = projectLinks([PC, MAC], {
  [pathKey(PC)]: "github.com/owner/shop",
  [pathKey(MAC)]: "github.com/owner/shop",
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

  it("never links two projects that only share a name", () => {
    const other = "remote://mac-env/Users/me/other/shop";
    const same = projectLinks([PC, other], {
      [pathKey(PC)]: "github.com/owner/shop",
      [pathKey(other)]: "github.com/someone/shop",
    });
    expect(otherProjectCopies(same, PC, () => false)).toEqual([]);
    // A project with no origin never links, even with the same name on both computers.
    const unlinked = projectLinks([PC, MAC], {});
    expect(otherProjectCopies(unlinked, PC, () => false)).toEqual([]);
  });
});

describe("copySessions", () => {
  it("takes a remote copy's conversations from its machine's list, newest first", () => {
    const result = copySessions(
      [MAC],
      [
        listed(hosted("old", 1)),
        listed(hosted("new", 9)),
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

  it("lists a copy's drafts like the open copy does", () => {
    const result = copySessions(
      [MAC, PC],
      [listed(hosted("remote-draft", 5, { draft: true }))],
      [local("local-draft", 6, { draft: true })],
    );
    expect(result.sessions.map((session) => session.id)).toEqual(["local-draft", "remote-draft"]);
  });

  it("marks a copy whose machine has not answered as stale", () => {
    const result = copySessions([MAC], [listed(hosted("cached", 1), false)], []);
    expect(result.stale.has(pathKey(MAC))).toBe(true);
  });

  it("carries the other machine's working and input state onto its rows without cross-device unsentDraft", () => {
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
    expect(result.sessions.find((session) => session.id === "typed")?.unsentDraft).toBeUndefined();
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
        local("other", 6, { cwd: "G:\\Projects\\other" }),
      ],
    );
    expect(result.sessions.map((session) => session.id)).toEqual(["mine"]);
  });

  it("keeps the same id on two computers as two rows", () => {
    const result = copySessions([PC, MAC], [listed(hosted("same", 5))], [local("same", 6)]);
    expect(result.sessions.map((session) => [session.id, session.cwd])).toEqual([
      ["same", PC],
      ["same", MAC],
    ]);
  });
});
