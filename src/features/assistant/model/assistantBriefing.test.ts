import { beforeEach, expect, it, vi } from "vitest";
const source = vi.hoisted(() => ({ request: vi.fn(), session: vi.fn() }));
vi.mock("./assistantHostRead", () => ({
  captureAssistantHostRead: async () => {
    const value = await source.request(
      "",
      "transport.ws.read.v2",
      "environment.describe",
      {},
      { kind: "local" },
    );
    return {
      environmentId: value.environmentId,
      epics: () => source.request("", "transport.ws.epics.v2", "epics.list", {}, { kind: "local" }),
    };
  },
}));
vi.mock("./assistantSessions", () => ({ readAssistantSession: source.session }));
import {
  assistantPresenceRecheckDelay,
  assistantPresenceState,
  msUntilClockTime,
  findAssistantApprovals,
  verifyAssistantApproval,
} from "./assistantBriefing";
import type { AssistantJob } from "../../../shared/model/host-contracts/assistant";
const job = {
  id: "job",
  epicId: "assistant-job",
  projectId: "project",
  title: "Retained work",
  status: "waiting",
  sessionIds: ["idle", "approval"],
} as AssistantJob;
let environmentId: string,
  plan: Record<string, unknown>,
  epic: Record<string, unknown>,
  session: Record<string, any>;
beforeEach(() => {
  environmentId = "host-original";
  plan = { tasks: [{ id: "one", title: "Original plan" }] };
  epic = {
    id: "assistant-job",
    projectIds: ["project"],
    status: "awaiting-approval",
    plan,
    updatedAt: 10,
  };
  session = {
    projectId: "project",
    status: "running",
    runId: "original-run",
    authorityGeneration: 2,
    session: {
      id: "approval",
      blocks: [
        { id: "block-one", approval: { requestId: 7, occurrenceId: "original-occurrence" } },
      ],
    },
  };
  source.request
    .mockReset()
    .mockImplementation(async (_cwd, _cap, method) =>
      method === "environment.describe" ? { environmentId } : [epic],
    );
  source.session
    .mockReset()
    .mockImplementation(async (id) =>
      id === "idle" ? { ...session, session: { id, blocks: [] } } : session,
    );
});
it("never resolves Epic or worker approval sources from quick jobs", async () => {
  const quick = {
    ...job,
    kind: "quick",
    projectId: null,
    projectIds: [],
    quickAction: { kind: "note", title: "Note", body: "Body" },
  } as any;
  expect((await findAssistantApprovals([quick])).targets).toEqual([]);
  expect(source.session).not.toHaveBeenCalled();
  await expect(
    verifyAssistantApproval(
      {
        kind: "goal",
        jobId: job.id,
        projectId: "project",
        epicId: job.epicId,
        environmentId,
        updatedAt: 10,
        planIdentity: JSON.stringify(plan),
        title: "Work",
      } as any,
      [quick],
    ),
  ).rejects.toThrow("linked job changed");
});
it("resolves the actual plan and pending provider source instead of assuming the first session needs approval", async () => {
  const result = await findAssistantApprovals([job]);
  expect(result.unavailable).toBe(0);
  expect(result.targets).toHaveLength(2);
  expect(result.targets[0]).toMatchObject({
    kind: "goal",
    environmentId,
    epicId: "assistant-job",
    projectId: "project",
  });
  expect(result.targets[1]).toMatchObject({
    kind: "session",
    sessionId: "approval",
    blockId: "block-one",
    requestId: 7,
    runId: "original-run",
  });
  expect(
    source.request.mock.calls.every((call) =>
      ["environment.describe", "epics.list"].includes(call[2]),
    ),
  ).toBe(true);
});
it("binds secondary workers and plan approvals to the complete saved job project set", async () => {
  const multi = { ...job, projectIds: ["project", "secondary"] };
  epic.projectIds = ["project", "secondary"];
  session.projectId = "secondary";
  const result = await findAssistantApprovals([multi]);
  expect(result.targets).toHaveLength(2);
  const planTarget = result.targets.find((target) => target.kind === "goal")!;
  const worker = result.targets.find((target) => target.kind === "session")!;
  expect(planTarget).toMatchObject({ projectId: "project", projectIds: ["project", "secondary"] });
  expect(worker.projectId).toBe("secondary");
  expect(source.session).toHaveBeenCalledWith(
    "approval",
    ["project", "secondary"],
    expect.objectContaining({ environmentId }),
  );
  await verifyAssistantApproval(worker, [multi]);
  await expect(verifyAssistantApproval(planTarget, [job])).rejects.toThrow("linked job changed");
  epic.projectIds = ["project", "secondary", "unreviewed"];
  expect(
    (await findAssistantApprovals([multi])).targets.some((target) => target.kind === "goal"),
  ).toBe(false);
});
it("keeps failed metadata reads unknown while retaining other verified targets", async () => {
  source.session.mockImplementation(async () => {
    throw new Error("offline");
  });
  const result = await findAssistantApprovals([job]);
  expect(result.targets).toHaveLength(1);
  expect(result.unavailable).toBe(2);
});
it("refuses changed Hosts, replaced approval occurrences, changed turns and changed plans even at the same timestamp", async () => {
  const { targets } = await findAssistantApprovals([job]);
  const provider = targets.find((target) => target.kind === "session")!;
  const epicTarget = targets[0];
  await expect(verifyAssistantApproval(provider, [job])).resolves.toBeUndefined();
  environmentId = "replacement";
  await expect(verifyAssistantApproval(provider, [job])).rejects.toThrow("computer changed");
  environmentId = "host-original";
  session.session.blocks[0].approval.occurrenceId = "replacement";
  await expect(verifyAssistantApproval(provider, [job])).rejects.toThrow("approval changed");
  session.session.blocks[0].approval.occurrenceId = "original-occurrence";
  session.runId = "replacement";
  await expect(verifyAssistantApproval(provider, [job])).rejects.toThrow("approval changed");
  epic.plan = { tasks: [{ id: "one", title: "Different plan" }] };
  await expect(verifyAssistantApproval(epicTarget, [job])).rejects.toThrow("plan changed");
});
it("reports stale, future, missing and unsupported activity as away, never unknown, while retaining the owner's Away and DND override", () => {
  const presence = { state: "present" as const, since: 0, updatedAt: 0 };
  const automaticPresence = {
    state: "present" as const,
    since: 0,
    updatedAt: 1000,
    supported: true,
  };
  expect(assistantPresenceState({ presence, automaticPresence }, 1001)).toMatchObject({
    detected: "present",
    effective: "present",
  });
  for (const automatic of [
    undefined,
    { ...automaticPresence, updatedAt: 400002 },
    { ...automaticPresence, updatedAt: 0 },
    { ...automaticPresence, supported: false },
  ]) {
    const state = assistantPresenceState({ presence, automaticPresence: automatic }, 400001);
    expect(state).toMatchObject({ detected: "away", effective: "away" });
    expect(state.automaticUpdatedAt).toBeUndefined();
  }
  // A reading inside the freshness window is still current.
  expect(
    assistantPresenceState(
      { presence, automaticPresence: { ...automaticPresence, updatedAt: 1000 } },
      250000,
    ).detected,
  ).toBe("present");
  expect(assistantPresenceState({ presence: { ...presence, state: "away" } }, 1001).effective).toBe(
    "away",
  );
  expect(
    assistantPresenceState({ presence: { ...presence, state: "dnd" }, automaticPresence }, 1001)
      .effective,
  ).toBe("dnd");
});
// #315: the presence chip and the notification bridge sleep until their next boundary.
it("computes the next presence freshness boundary, or none for an idle chip", () => {
  const reading = { state: "present" as const, since: 0, updatedAt: 1000, supported: true };
  expect(assistantPresenceRecheckDelay(reading, 1001)).toBe(300000);
  expect(assistantPresenceRecheckDelay(reading, 301000)).toBe(1);
  expect(assistantPresenceRecheckDelay(reading, 301001)).toBeUndefined();
  expect(assistantPresenceRecheckDelay({ ...reading, updatedAt: 5000 }, 1000)).toBe(4000);
  expect(assistantPresenceRecheckDelay({ ...reading, supported: false }, 1001)).toBeUndefined();
  expect(assistantPresenceRecheckDelay(undefined, 1001)).toBeUndefined();
});
it("computes the delay to the next local clock time, rolling to tomorrow once it has passed", () => {
  const now = new Date(2026, 5, 10, 8, 30, 0, 0);
  expect(msUntilClockTime("09:00", now)).toBe(30 * 60 * 1000);
  expect(msUntilClockTime("08:30", now)).toBe(24 * 60 * 60 * 1000);
  expect(msUntilClockTime("07:00", now)).toBe(22.5 * 60 * 60 * 1000);
});
