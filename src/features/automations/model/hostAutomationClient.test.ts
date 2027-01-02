import { describe, expect, it, vi } from "vitest";
import * as sharedI18n from "../../../shared/i18n";
import * as connections from "../../connections/model/connections";
import { LOCAL_SYNC_MACHINE_NAME } from "../../connections/model/localSync";
import type { RemoteMachine } from "../../connections/model/protocol";
import { automationScheduleLabel, draftFromAutomation, newAutomationDraft } from "./automations";
import {
  BACKGROUND_TRIGGER_ERROR,
  automationFromHost,
  backgroundMachineFor,
  decideHostAutomationRun,
  hostAutomationFromDraft,
  hostProjectCwd,
  previewHostAutomation,
  saveHostAutomation,
  setHostAutomationEnabled,
  stopHostAutomationRun,
} from "./hostAutomationClient";
import {
  HOST_AUTOMATION_PROJECT_TASKS,
  parseHostAutomation,
  type HostAutomation,
} from "./hostAutomations";
import * as snapshot from "./machineSnapshot";
import { createAutomationTrigger } from "./automations";

const mac: RemoteMachine = {
  id: "machine-mac",
  name: "MacBook",
  endpoint: "http://127.0.0.1:41000",
  environmentId: "env-mac",
  ssh: { target: "me@macbook", remotePort: 3774 },
};
const local: RemoteMachine = {
  id: "machine-local",
  name: LOCAL_SYNC_MACHINE_NAME,
  endpoint: "http://127.0.0.1:3774",
  environmentId: "env-local",
};

const stored: HostAutomation = {
  id: "nightly",
  name: "Nightly audit",
  prompt: "Review the repository",
  projectId: "project-1",
  harness: "claude",
  model: "claude:test",
  modelSettings: {},
  runtimeMode: "auto",
  scheduleKind: "daily",
  minute: 0,
  time: "02:30",
  dayOfWeek: 1,
  maxRunMinutes: 60,
  maxRunsPerDay: 2,
  enabled: true,
  nextRunAt: 10,
  lastRunStatus: "succeeded",
  createdAt: 1,
  updatedAt: 2,
};

describe("background automations", () => {
  it("validates host timezone with runtime-default shared date formatting", async () => {
    const remote = vi
      .spyOn(connections, "remoteRequest")
      .mockResolvedValue({ timeZone: "Europe/Istanbul", nextRunAt: 10 });
    const formatter = vi.spyOn(sharedI18n, "dateTimeFormat");
    try {
      await previewHostAutomation("machine", {} as Parameters<typeof previewHostAutomation>[1]);
      expect(formatter).toHaveBeenCalledWith(undefined, { timeZone: "Europe/Istanbul" });
    } finally {
      remote.mockRestore();
      formatter.mockRestore();
    }
  });

  it("runs a remote project on its own machine and a local one on this computer", () => {
    expect(backgroundMachineFor([mac, local], "remote://env-mac/Users/me/app")).toBe(mac);
    expect(backgroundMachineFor([mac, local], "G:/Projects/app")).toBe(local);
    expect(backgroundMachineFor([mac], "G:/Projects/app")).toBeUndefined();
    expect(backgroundMachineFor([local], "remote://env-mac/Users/me/app")).toBeUndefined();
  });

  it("addresses a host project as a remote path unless the host is this computer", () => {
    const project = { id: "project-1", cwd: "/Users/me/app", name: "app" };
    expect(hostProjectCwd(mac, project)).toBe("remote://env-mac/Users/me/app");
    expect(hostProjectCwd(local, { ...project, cwd: "G:/Projects/app" })).toBe("G:/Projects/app");
  });

  it("shows a host automation as a single time trigger on its machine", () => {
    const automation = automationFromHost(mac, "remote://env-mac/Users/me/app", stored);
    expect(automation).toMatchObject({
      id: "nightly",
      cwd: "remote://env-mac/Users/me/app",
      triggerKind: "time",
      scheduleKind: "daily",
      time: "02:30",
      maxRunMinutes: 60,
      lastRunStatus: "succeeded",
      host: {
        machineId: "machine-mac",
        machineName: "MacBook",
        projectId: "project-1",
      },
    });
    expect(automation.triggers).toHaveLength(1);
    expect(automationFromHost(local, "G:/app", stored).host?.machineName).toBe("this computer");
  });

  it("round-trips a host automation through the editor draft", () => {
    const draft = draftFromAutomation(
      automationFromHost(mac, "remote://env-mac/Users/me/app", stored),
    );
    expect(draft.runInBackground).toBe(true);
    const {
      nextRunAt: _nextRunAt,
      lastRunStatus: _lastRunStatus,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      ...input
    } = stored;
    expect(hostAutomationFromDraft(draft, "nightly", "project-1")).toEqual({
      ...input,
      missedRunGraceMinutes: 720,
    });
  });

  it("keeps saved files, strips local paths from new steps and clears deliberately removed attachments", () => {
    const old = {
      id: crypto.randomUUID(),
      kind: "file" as const,
      mimeType: "text/plain",
      size: 5,
      name: "brief.txt",
    };
    const image = {
      id: crypto.randomUUID(),
      kind: "image" as const,
      mimeType: "image/png",
      size: 4,
      name: "sample.png",
    };
    const draft = draftFromAutomation(
      automationFromHost(local, "G:/app", { ...stored, attachments: [old] }),
    );
    expect(draft.hostConfiguration?.attachments).toEqual([old]);
    const file = { ...image, path: "G:/private/sample.png", data: "YWJjZA==" };
    draft.workRecipe = {
      version: 1,
      steps: [
        {
          id: "step-1",
          kind: "task",
          title: "Check",
          request: "Verify visual",
          attachments: [file],
        },
        { id: "step-2", kind: "decision", title: "", question: "\nApprove?\nExplain the result." },
        { id: "step-3", kind: "task", title: "", request: "🎯".repeat(200) },
      ],
    };
    const save = () => hostAutomationFromDraft(draft, "nightly", "project-1");
    const result = parseHostAutomation(save());
    expect(result.attachments).toEqual([old]);
    expect(result.recipe?.steps[0]).toMatchObject({ title: "Check", attachments: [image] });
    expect(result.recipe?.steps[1].title).toBe("Approve?");
    expect(result.recipe?.steps[2].title).toBe("🎯".repeat(100));
    expect(JSON.stringify(result)).not.toContain("private");
    draft.attachments = [];
    expect(parseHostAutomation(save()).attachments).toEqual([]);
    delete draft.attachments;
    expect(parseHostAutomation(save())).not.toHaveProperty("attachments");
  });

  it("keeps a one-time host automation one-time through the editor draft", () => {
    const runAt = new Date("2026-10-08T09:00:00").getTime();
    const once = { ...stored, scheduleKind: "once" as const, runAt };
    const automation = automationFromHost(mac, "remote://env-mac/Users/me/app", once);
    expect(automation.hostRunAt).toBe(runAt);
    expect(automationScheduleLabel(automation)).toMatch(/^Once, /);
    const saved = hostAutomationFromDraft(draftFromAutomation(automation), "nightly", "project-1");
    expect(saved).toMatchObject({ scheduleKind: "once", runAt });
  });

  it("leaves project-only options out of a General automation the Host would refuse", () => {
    const draft = {
      ...draftFromAutomation(automationFromHost(local, "", { ...stored, projectId: "" })),
      workspaceMode: "current" as const,
      workExecutor: { kind: "crew" as const, crewDefinitionId: "crew" },
      workHelpers: { mode: "off" as const },
    };
    const saved = hostAutomationFromDraft(draft, stored.id, "");
    expect(saved).not.toHaveProperty("isolate");
    expect(saved).not.toHaveProperty("executor");
    expect(saved).not.toHaveProperty("helpers");
    expect(() => parseHostAutomation(saved)).not.toThrow();
  });

  it("refuses event triggers and more than one schedule", () => {
    const draft = newAutomationDraft("G:/app", "claude", "claude:test");
    expect(() => hostAutomationFromDraft(draft, "id", "project-1")).toThrow(
      BACKGROUND_TRIGGER_ERROR,
    );
    const time = createAutomationTrigger("time", "daily");
    expect(() =>
      hostAutomationFromDraft(
        { ...draft, triggers: [time, createAutomationTrigger("time", "hourly")] },
        "id",
        "project-1",
      ),
    ).toThrow(BACKGROUND_TRIGGER_ERROR);
    expect(() =>
      hostAutomationFromDraft(
        {
          ...draft,
          triggers: [createAutomationTrigger("github", "pull_request_opened")],
        },
        "id",
        "project-1",
      ),
    ).toThrow(BACKGROUND_TRIGGER_ERROR);
  });
});

it.each([true, false])(
  "preserves an explicit background automation checkout choice (%s) through editing",
  (isolate) => {
    const draft = draftFromAutomation(
      automationFromHost(mac, "remote://env-mac/Users/me/app", { ...stored, isolate }),
    );
    expect(draft.workspaceMode).toBe(isolate ? "worktree" : "current");
    expect(hostAutomationFromDraft(draft, stored.id, stored.projectId).isolate).toBe(isolate);
  },
);

it("preserves routing choice and account through Host cards, editing and save payloads", () => {
  const original = {
    ...stored,
    modelChoice: { kind: "pool" as const, poolId: "pool" },
    providerAccountId: "account",
  };
  const draft = draftFromAutomation(
    automationFromHost(mac, "remote://env-mac/Users/me/app", original),
  );
  expect(draft).toMatchObject({ modelChoice: original.modelChoice, providerAccountId: "account" });
  expect(hostAutomationFromDraft(draft, original.id, original.projectId)).toMatchObject({
    modelChoice: original.modelChoice,
    providerAccountId: "account",
  });
});

it("preserves projectless continuous and Project scan contracts through editing", () => {
  const source: HostAutomation = {
    ...stored,
    projectId: "",
    trigger: { kind: "continuous", minimumGapMinutes: 45 },
    template: { kind: "project-scan", sourceStewardId: "legacy" },
    missedRunGraceMinutes: 15,
  };
  const draft = draftFromAutomation(automationFromHost(local, "", source));
  expect(draft.cwd).toBe("");
  expect(draft.hostMachineId).toBe(local.id);
  expect(hostAutomationFromDraft({ ...draft, name: "Updated" }, source.id, "")).toMatchObject({
    projectId: "",
    name: "Updated",
    trigger: source.trigger,
    template: source.template,
    missedRunGraceMinutes: 15,
  });
});

describe("saving a background automation", () => {
  it("names the Host record the editor opened, so an edit made elsewhere is refused", async () => {
    const automation = automationFromHost(mac, "remote://env-mac/Users/me/app", stored);
    const draft = { ...draftFromAutomation(automation), name: "Renamed" };
    const capabilities = vi
      .spyOn(snapshot, "machineCapabilities")
      .mockResolvedValue([HOST_AUTOMATION_PROJECT_TASKS]);
    const projects = vi
      .spyOn(snapshot, "machineProjects")
      .mockResolvedValue([{ id: "project-1", cwd: "/Users/me/app", name: "app" }]);
    const remote = vi.spyOn(connections, "remoteRequest").mockResolvedValue(stored);
    try {
      await saveHostAutomation([mac], draft);
      const [, method, params] = remote.mock.calls[0];
      expect(method).toBe("automations.save");
      expect((params as { automation: unknown }).automation).toMatchObject({
        name: "Renamed",
        expectedConfiguration: stored,
      });
      const unnamed = { ...draft, name: " ", prompt: "Check dependencies\nReport failures" };
      await saveHostAutomation([mac], unnamed);
      const legacy = (remote.mock.calls[1][2] as { automation: unknown }).automation;
      expect(legacy).toMatchObject({ name: "Check dependencies" });
      expect(legacy).not.toHaveProperty("autoTitles");
      capabilities.mockResolvedValue([
        HOST_AUTOMATION_PROJECT_TASKS,
        "automations.titles.v1",
        "automations.recipes",
      ]);
      await saveHostAutomation([mac], {
        ...unnamed,
        workRecipe: {
          version: 1,
          steps: [
            { id: "one", kind: "task", title: "", request: "Run tests" },
            { id: "two", kind: "decision", title: "Review", question: "Proceed?" },
          ],
        },
      });
      expect(remote.mock.calls[2][2]).toMatchObject({
        automation: {
          name: "Run tests · Review",
          autoTitles: { name: true, steps: ["one"] },
          expectedConfiguration: stored,
        },
      });
    } finally {
      remote.mockRestore();
      projects.mockRestore();
      capabilities.mockRestore();
    }
  });

  it("keeps a plan action and the review choice through an edit", () => {
    const plan: HostAutomation = { ...stored, action: "plan", review: false };
    const draft = { ...draftFromAutomation(automationFromHost(mac, "/app", plan)), name: "R" };
    expect(hostAutomationFromDraft(draft, plan.id, "project-1")).toMatchObject({
      action: "plan",
      review: false,
    });
    const task = draftFromAutomation(automationFromHost(mac, "/app", stored));
    const sent = hostAutomationFromDraft(task, stored.id, "project-1");
    expect(sent).not.toHaveProperty("action");
    expect(sent).not.toHaveProperty("review");
  });
});

describe("pausing a background automation", () => {
  it("sends only the Host's own record, flipped, as the guarded save", async () => {
    // A legacy row has no missedRunGraceMinutes; rebuilding it from the board's
    // copy would add one and the Host would call that a concurrent edit.
    const automation = automationFromHost(mac, "remote://env-mac/Users/me/app", stored);
    const remote = vi.spyOn(connections, "remoteRequest").mockResolvedValue(stored);
    try {
      await setHostAutomationEnabled(automation, false);
      const [machineId, method, params] = remote.mock.calls[0];
      expect(machineId).toBe("machine-mac");
      expect(method).toBe("automations.save");
      const { automation: sent } = params as {
        automation: HostAutomation & { expectedConfiguration: HostAutomation };
      };
      expect(sent).toEqual({ ...stored, enabled: false, expectedConfiguration: stored });
      expect(sent).not.toHaveProperty("missedRunGraceMinutes");
    } finally {
      remote.mockRestore();
    }
  });

  it("keeps the opened record when a later list rewrites the board row", () => {
    const automation = automationFromHost(mac, "remote://env-mac/Users/me/app", stored);
    expect(automation.host?.configuration).toEqual(stored);
    expect(automation.host?.configuration).not.toBe(stored);
  });

  it("refuses without calling the Host when the row has no opened record", async () => {
    const automation = automationFromHost(mac, "remote://env-mac/Users/me/app", stored);
    const legacy = { ...automation, host: { ...automation.host!, configuration: undefined } };
    const remote = vi.spyOn(connections, "remoteRequest").mockResolvedValue(stored);
    try {
      await expect(setHostAutomationEnabled(legacy, false)).rejects.toThrow(
        "Configuration changed in another client",
      );
      expect(remote).not.toHaveBeenCalled();
    } finally {
      remote.mockRestore();
    }
  });

  it("guards stepId on automations.decide for older strict Hosts and never retries without it (8-2)", async () => {
    const remote = vi
      .spyOn(connections, "remoteRequest")
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Decision already answered"));
    try {
      // Guarded Host: always sends stepId, including for the first decision.
      await decideHostAutomationRun("machine-mac", "nightly", "run-1", true, "step-1", {
        guarded: true,
        firstDecision: true,
      });
      expect(remote).toHaveBeenNthCalledWith(
        1,
        "machine-mac",
        "automations.decide",
        { automationId: "nightly", runId: "run-1", approve: true, stepId: "step-1" },
        false,
        true,
      );
      // Older strict Host (no automations.decision-guard): omits stepId only for the first decision.
      await decideHostAutomationRun("machine-mac", "nightly", "run-1", true, "step-1", {
        guarded: false,
        firstDecision: true,
      });
      expect(remote).toHaveBeenNthCalledWith(
        2,
        "machine-mac",
        "automations.decide",
        { automationId: "nightly", runId: "run-1", approve: true },
        false,
        true,
      );
      // Older strict Host: later decision still sends stepId so an ambiguous approval is refused.
      await decideHostAutomationRun("machine-mac", "nightly", "run-1", true, "step-2", {
        guarded: false,
        firstDecision: false,
      });
      expect(remote).toHaveBeenNthCalledWith(
        3,
        "machine-mac",
        "automations.decide",
        { automationId: "nightly", runId: "run-1", approve: true, stepId: "step-2" },
        false,
        true,
      );
      // Never retries without stepId after a rejection.
      await expect(
        decideHostAutomationRun("machine-mac", "nightly", "run-1", false, "step-2", {
          guarded: true,
          firstDecision: false,
        }),
      ).rejects.toThrow("Decision already answered");
      expect(remote).toHaveBeenCalledTimes(4);
    } finally {
      remote.mockRestore();
    }
  });

  it("calls automations.stopRun to stop an active run (9-2)", async () => {
    const remote = vi.spyOn(connections, "remoteRequest").mockResolvedValue(undefined);
    try {
      await stopHostAutomationRun("machine-mac", "nightly", "run-active");
      expect(remote).toHaveBeenCalledWith(
        "machine-mac",
        "automations.stopRun",
        { automationId: "nightly", runId: "run-active" },
        false,
        true,
      );
    } finally {
      remote.mockRestore();
    }
  });
});
