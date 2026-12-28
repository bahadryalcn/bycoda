// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostSessionSummary } from "../../../features/connections/model/protocol";
import type { RemoteRailSession } from "../../../features/connections/model/remoteRailSessions";
import { useLockSnapshot } from "../../../features/group-lock/hooks/useGroupLock";
import type { LiveAgent } from "../../../features/sessions/model/liveAgents";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { useLiveAgentStatus, withOtherWindowAgents } from "./useSessionStatusSets";

vi.mock("../../model/useWindowLiveAgents", () => ({
  useWindowLiveAgents: (agents: LiveAgent[]) => agents,
}));

const row = (id: string, patch: Partial<HostSessionSummary> = {}): RemoteRailSession => ({
  project: "/shop",
  fresh: true,
  session: {
    id,
    projectId: "/shop",
    revision: 1,
    status: "running",
    updatedAt: 1,
    title: id,
    harness: "claude",
    ...patch,
  },
});
const tab = (id: string): Session => ({ ...newSession("claude", "/shop"), id, busy: true });

const empty: never[] = [];
const stable = {
  tabs: empty,
  listedRemoteSessions: empty,
  listedInputs: new Map(),
  projectedRemoteHostIds: new Map<string, string>(),
  unseenFinishedIds: new Set<string>(),
  unopenedRemote: empty,
  remoteUnseenFinishedIds: new Set(["finished"]),
  liveAgentsEnabled: true,
};
let status!: ReturnType<typeof useLiveAgentStatus>;
function Probe({ sessions, listed }: { sessions: Session[]; listed: RemoteRailSession[] }) {
  status = useLiveAgentStatus({
    ...stable,
    sessions,
    listedLocalSessions: listed,
    lockSnapshot: useLockSnapshot(),
  });
  return null;
}

let root: Root;
const none: Session[] = [];
const show = (listed: RemoteRailSession[], sessions = none) =>
  act(async () => root.render(createElement(Probe, { sessions, listed })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("gives sessions only the Host runs the same state as open ones, without repeating a tab", async () => {
  await show(
    [
      row("tab"),
      row("working"),
      row("commands", { waiting: { kind: "commands", count: 1, since: 1 } }),
      row("asking", { needsInput: true }),
      row("waiting", { waiting: { kind: "delegated", count: 1, since: 1 } }),
      row("finished", { status: "idle" }),
      { ...row("cached"), fresh: false },
    ],
    [tab("tab")],
  );
  expect(status.liveAgents.map((agent) => agent.id).sort()).toEqual([
    "asking",
    "commands",
    "finished",
    "tab",
    "waiting",
    "working",
  ]);
  const rows = withOtherWindowAgents(
    { busy: new Set(["tab"]), approval: new Set(), waits: new Map() },
    status.otherWindowAgents,
  );
  expect([...rows.busy].sort()).toEqual(["commands", "tab", "working"]);
  expect([...rows.approval]).toEqual(["asking"]);
  expect([...rows.waits.keys()]).toEqual(["waiting"]);
});

it("does not go through the listed rows again when an open session changes", async () => {
  let reads = 0;
  const listed = Array.from({ length: 400 }, (_, index) => {
    const { session, ...rest } = row(`host-${index}`, { status: index % 20 ? "idle" : "running" });
    return {
      ...rest,
      get session() {
        reads += 1;
        return session;
      },
    };
  });
  await show(listed, [tab("open")]);
  reads = 0;
  await show(listed, [{ ...tab("open"), title: "Renamed" }]);
  expect(reads).toBe(0);
});
