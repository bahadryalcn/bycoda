import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostSessionSummary } from "../../../features/connections/model/protocol";
import {
  DELEGATION_PARENT_KEY,
  type DelegationParent,
} from "../../../shared/model/host-contracts/delegation";
import { newSession, type Session } from "../../../features/sessions/model/session";
import type { LiveAgent } from "../../../features/sessions/model/liveAgents";
import {
  computeSessionWaits,
  withRemoteRowStatus,
  wakeRecheckDelay,
  withOtherWindowAgents,
} from "./useSessionStatusSets";

function session(id: string, patch: Partial<Session> = {}): Session {
  return { ...newSession("claude", "/repo"), id, blocks: [], ...patch };
}

function child(
  id: string,
  parentSessionId: string,
  startedAt: number,
  patch: Partial<Session> = {},
) {
  const link: DelegationParent = {
    parentSessionId,
    runId: `run-${id}`,
    kind: "subagent",
    model: "codex:gpt-a",
    startedAt,
  };
  return session(id, {
    modelSettings: { [DELEGATION_PARENT_KEY]: JSON.stringify(link) },
    ...patch,
  });
}

describe("computeSessionWaits", () => {
  it("waits idle parents on their own running children only", () => {
    const waits = computeSessionWaits([
      session("p1"),
      session("p2"),
      session("p3"),
      child("c1", "p1", 10, { busy: true }),
      child("c2", "p1", 5, { busy: true }),
      child("c3", "p2", 7),
    ]);
    expect(waits.get("p1")).toEqual({ kind: "delegated", count: 2, since: 5 });
    expect(waits.has("p2")).toBe(false);
    expect(waits.has("p3")).toBe(false);
    expect(waits.has("c1")).toBe(false);
  });

  it("waits busy sessions on background work and leaves plain busy sessions working", () => {
    const waits = computeSessionWaits([
      session("bg", {
        busy: true,
        backgroundTasks: ["server"],
        backgroundAgents: 0,
      }),
      session("plain", { busy: true }),
    ]);
    expect(waits.get("bg")?.kind).toBe("commands");
    expect(waits.has("plain")).toBe(false);
  });
});

describe("row status with listed host sessions", () => {
  afterEach(() => vi.unstubAllGlobals());
  const project = "remote://env/repo";
  const row = (patch: Partial<HostSessionSummary> & { id: string }) => ({
    project,
    session: {
      projectId: "p",
      revision: 1,
      status: "idle" as const,
      updatedAt: 1,
      title: patch.id,
      harness: "claude" as const,
      ...patch,
    },
  });
  const watch = (until?: number) => [
    { kind: "pull-request" as const, label: "acme/app#9", since: 10, until },
  ];

  it("shows working Host rows in All sessions before and after the remote list catches up", () => {
    const local = { busy: new Set(["shell"]), approval: new Set<string>(), waits: new Map() };
    const listed = [
      { ...row({ id: "bound" }), fresh: true },
      { ...row({ id: "unopened", status: "running" }), fresh: true },
      { ...row({ id: "asking", status: "running", needsInput: true }), fresh: true },
      { ...row({ id: "cached", status: "running" }), fresh: false },
    ];
    const sessionFor = (id: string) => (id === "shell" ? "bound" : undefined);
    const status = withRemoteRowStatus(local, listed, sessionFor);
    expect(status.busy).toEqual(new Set(["shell", "bound", "unopened"]));
    expect(status.approval).toEqual(new Set(["asking"]));
    expect(local.busy).toEqual(new Set(["shell"]));
    const finished = withRemoteRowStatus(
      { ...local, busy: new Set() },
      listed.slice(0, 1),
      sessionFor,
    );
    expect(finished.busy.size).toBe(0);
  });

  it("keeps input and waiting states on the Host rows of bound tabs", () => {
    const wait = { kind: "delegated" as const, count: 1 };
    const status = withRemoteRowStatus(
      { busy: new Set(), approval: new Set(["asking"]), waits: new Map([["waiting", wait]]) },
      [],
      (id) => `host-${id}`,
    );
    expect(status.approval.has("host-asking")).toBe(true);
    expect(status.waits.get("host-waiting")).toBe(wait);
  });

  it("keys host rows by host id and gives a bound local tab the Host wake sources", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ shell: "host-1" }),
    });
    const waits = computeSessionWaits(
      [session("shell"), session("local")],
      [row({ id: "host-1", wakeSources: watch() }), row({ id: "host-2" })],
      50,
    );
    expect(waits.get("host-1")).toMatchObject({ kind: "pull-request", label: "acme/app#9" });
    expect(waits.get("shell")).toMatchObject({ kind: "pull-request", since: 10 });
    expect(waits.has("local")).toBe(false);
    expect(waits.has("host-2")).toBe(false);
  });

  it("clears Waiting when the watch ends or its until passes", () => {
    const open = [session("h")];
    expect(
      computeSessionWaits(open, [row({ id: "h", wakeSources: watch() })], 50).get("h"),
    ).toEqual(expect.objectContaining({ kind: "pull-request" }));
    expect(computeSessionWaits([], [row({ id: "h", wakeSources: watch(100) })], 99).has("h")).toBe(
      true,
    );
    expect(computeSessionWaits([], [row({ id: "h", wakeSources: watch(100) })], 100).has("h")).toBe(
      false,
    );
    expect(computeSessionWaits([], [row({ id: "h" })], 0).has("h")).toBe(false);
  });
});

describe("wakeRecheckDelay", () => {
  const MAX_TIMEOUT_MS = 2_147_483_647;
  const now = 1_000_000;

  it("never schedules a delay setTimeout would overflow, however far the expiry", () => {
    const monthAhead = now + 31 * 24 * 60 * 60 * 1000;
    expect(wakeRecheckDelay(monthAhead, now)).toBeLessThanOrEqual(MAX_TIMEOUT_MS);
    expect(wakeRecheckDelay(monthAhead, now)).toBe(60_000);
  });

  it("waits the exact remaining time plus one ms for a near expiry", () => {
    expect(wakeRecheckDelay(now + 5_000, now)).toBe(5_001);
  });

  it("fires right away for an expiry that has already passed", () => {
    expect(wakeRecheckDelay(now - 1, now)).toBe(1);
    expect(wakeRecheckDelay(now, now)).toBe(1);
  });
});

describe("withOtherWindowAgents", () => {
  const agent = (id: string, patch: Partial<LiveAgent> = {}): LiveAgent => ({
    ownerWindowLabel: "window-2",
    id,
    cwd: "/repo",
    title: id,
    harness: "claude",
    activity: "",
    needsApproval: false,
    done: false,
    ...patch,
  });
  const local = {
    busy: new Set(["local-busy"]),
    approval: new Set(["local-asking"]),
    waits: new Map(),
  };

  it("keeps the local sets when no other window runs anything", () => {
    expect(withOtherWindowAgents(local, [])).toBe(local);
  });

  it("shows another window's working, asking and waiting conversations on their rows", () => {
    const wait = { kind: "delegated" as const, count: 1 };
    const status = withOtherWindowAgents(local, [
      agent("working"),
      agent("asking", { needsApproval: true }),
      agent("waiting", { waiting: wait }),
      agent("finished", { done: true }),
    ]);
    expect([...status.busy].sort()).toEqual(["local-busy", "working"]);
    expect([...status.approval].sort()).toEqual(["asking", "local-asking"]);
    expect(status.waits.get("waiting")).toBe(wait);
    expect(status.busy.has("finished")).toBe(false);
    expect(local.busy.size).toBe(1);
  });
});
