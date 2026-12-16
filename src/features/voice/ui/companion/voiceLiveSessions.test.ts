// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  DELEGATION_PARENT_KEY,
  type DelegationParent,
} from "../../../../shared/model/host-contracts/delegation";
import { delegatedBlockId } from "../../../sessions/model/delegatedAgents";
import { newSession, type Block, type Session } from "../../../sessions/model/session";
import { voiceLiveSessions } from "./voiceLiveSessions";

const ask: Block = { id: "ask", role: "user", text: "Fix the parser.", startedAt: 1_000 };

function session(id: string, patch: Partial<Session> = {}): Session {
  return {
    ...newSession("codex", "/repo", "codex:gpt-a"),
    id,
    title: id,
    blocks: [ask],
    ...patch,
  };
}

function child(
  id: string,
  parentSessionId: string,
  patch: Partial<Session> = {},
  link: Partial<DelegationParent> = {},
): Session {
  const base = session(id, patch);
  const parent: DelegationParent = {
    parentSessionId,
    runId: `run-${id}`,
    kind: "subagent",
    model: "codex:gpt-a",
    startedAt: 2_000,
    ...link,
  };
  return {
    ...base,
    modelSettings: { ...base.modelSettings, [DELEGATION_PARENT_KEY]: JSON.stringify(parent) },
  };
}

const run = (id: string, status: string): Block => ({
  id,
  role: "tool",
  text: `Agent: ${id}`,
  tool: { kind: "agent", status },
});

const everything = () => true;

describe("voiceLiveSessions", () => {
  it("is empty while nothing runs, including queued follow-ups and finished runs", () => {
    const live = voiceLiveSessions(
      [
        session("idle", {
          blocks: [ask, run("old", "completed")],
          queuedMessages: [{ id: "q1", text: "later" }] as Session["queuedMessages"],
        }),
        child("done-child", "idle"),
      ],
      { visible: everything },
    );
    expect(live).toEqual({ sessions: [], working: 0, needsInput: 0, subagents: 0 });
  });

  it("counts a working session once with its native and delegated subagents", () => {
    const card = run(delegatedBlockId("kid"), "in_progress");
    const live = voiceLiveSessions(
      [
        session("root", { busy: true, blocks: [ask, run("native", "in_progress"), card] }),
        child("kid", "root", { busy: true, blocks: [ask, run("inner", "in_progress")] }),
        child("grandkid", "kid", { busy: true }),
      ],
      { visible: everything },
    );
    expect(live.working).toBe(1);
    // The native run, the delegated child (its card is the same run) and the child's own two.
    expect(live.subagents).toBe(4);
    expect(live.sessions.map((row) => row.id)).toEqual(["root"]);
  });

  it("trusts a finished child over the unfinished card in its parent's transcript", () => {
    const card = run(delegatedBlockId("kid"), "in_progress");
    const live = voiceLiveSessions(
      [session("root", { busy: true, blocks: [ask, card] }), child("kid", "root")],
      { visible: everything },
    );
    expect(live).toMatchObject({ working: 1, subagents: 0 });
  });

  it("shows a parent that only waits for delegated work as waiting, not working", () => {
    const live = voiceLiveSessions([session("root"), child("kid", "root", { busy: true })], {
      visible: everything,
    });
    expect(live).toMatchObject({ working: 0, subagents: 1 });
    expect(live.sessions[0]?.state).toBe("waiting");
  });

  it("keeps a session that needs the owner out of the working count", () => {
    const live = voiceLiveSessions(
      [session("ask", { busy: true, pendingOwnerApproval: true } as Partial<Session>)],
      { visible: everything },
    );
    expect(live).toMatchObject({ working: 0, needsInput: 1 });
  });

  it("leaves out locked and out-of-scope work, parents and children alike", () => {
    const live = voiceLiveSessions(
      [
        session("locked", { busy: true, cwd: "/locked", blocks: [ask, run("s", "running")] }),
        child("locked-kid", "locked", { busy: true, cwd: "/locked" }),
        session("open", { busy: true }),
        // Never a root of its own, even when its parent cannot claim it.
        child("stray", "open", { busy: true, cwd: "/elsewhere" }),
      ],
      {
        visible: (cwd) => cwd !== "/locked",
        elsewhere: [
          {
            id: "remote",
            cwd: "/locked",
            title: "remote",
            harness: "codex",
            done: false,
            needsApproval: false,
          },
        ],
      },
    );
    expect(live).toMatchObject({ working: 1, subagents: 0 });
    expect(live.sessions.map((row) => row.id)).toEqual(["open"]);
  });

  it("adds work running elsewhere without counting a mounted session twice", () => {
    const agent = { cwd: "/repo", harness: "codex" as const, done: false, needsApproval: false };
    const live = voiceLiveSessions([session("here", { busy: true })], {
      visible: everything,
      elsewhere: [
        { ...agent, id: "here", title: "here" },
        { ...agent, id: "there", title: "there" },
        { ...agent, id: "there", title: "there" },
        { ...agent, id: "finished", title: "finished", done: true },
      ],
    });
    expect(live.working).toBe(2);
    expect(live.sessions.map((row) => row.id)).toEqual(["here", "there"]);
  });
});
