import {
  HostAutomationSchema,
  type HostAutomation,
} from "../../../src/shared/model/host-contracts/automations";
import { TriggerRow } from "../../../src/features/automations/ui/TriggerEditor";
import { createAutomationTrigger } from "../../../src/features/automations/model/automations";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AutomationsView } from "../../../src/features/automations/ui/AutomationsView";
import { AutomationProposalDialog } from "../../../src/features/automations/ui/AutomationProposalDialog";
import { openAutomationProposal } from "../../../src/features/automations/model/automationProposalStore";
import { newSession } from "../../../src/features/sessions/public/session";
import type { AutomationRun } from "../../../src/features/automations/model/automations";
import { ModelSourceContext } from "../../../src/features/sessions/ui/modelSource";
import {
  modelsFor,
  resolveModel,
  findModel,
  setHarnessModels,
} from "../../../src/features/sessions/model/models";
import { languageReady, setLanguagePreference } from "../../../src/shared/i18n";
import "../../../src/styles/index.css";

// Every operation stays in this memory-only fixture. No host/provider is contacted.
// The Host stores every automation. By default that is one General automation, which the
// automation editor edits; ?hostWork is a project automation, edited in the work composer.
// ?runs=mixed fills the run history with every status, ?runs=error fails the first
// read (Retry succeeds) and ?runs=slow keeps it loading until releaseRuns() is called.
const runsMode = new URLSearchParams(location.search).get("runs");
// ?host=offline has nothing but one unavailable Host; ?host=partial has this computer empty + tailm offline.
const hostParam = new URLSearchParams(location.search).get("host");
const offlineHostMode = hostParam === "offline";
const partialHostMode = hostParam === "partial";
// ?connected adds a connected computer; its project is offered beside this computer's.
const connectedMode = new URLSearchParams(location.search).has("connected");
const connectedHost = {
  id: "fixture-connected",
  name: "Workshop PC",
  endpoint: "http://fixture-connected.invalid:3774",
  environmentId: "fixture-connected-environment",
};
const connectedProject = { id: "connected-project", cwd: "/srv/shop", name: "shop" };
// ?empty is first use: nothing saved and nothing unreachable. ?many fills the list past the
// filter threshold.
const emptyMode = new URLSearchParams(location.search).has("empty");
const manyMode = new URLSearchParams(location.search).has("many");
const workScope = new URLSearchParams(location.search).has("workScope");
const remoteMachine = {
  id: "fixture-tailm",
  name: "tailm",
  endpoint: "http://fixture-tailm.invalid:3774",
  environmentId: "fixture-tailm-environment",
};
const hostWork = workScope || new URLSearchParams(location.search).has("hostWork");
const fixtureHost = {
  id: "fixture-work",
  name: "This computer (local sync)",
  localHost: true,
  environmentId: "fixture-work",
  endpoint: "http://127.0.0.1:1",
};
const hostProject = {
  id: "fixture-project",
  cwd: "C:/fixture/project",
  name: "Fixture project",
};
let hostAutomation: HostAutomation = {
  id: "fixture-review",
  name: hostWork ? "Project review" : "Daily review",
  prompt: "Review fixture activity and report findings",
  projectId: hostWork ? hostProject.id : "",
  harness: "claude",
  model: "claude:fixture",
  modelSettings: {},
  runtimeMode: "supervised",
  scheduleKind: "daily",
  minute: 0,
  time: "09:00",
  dayOfWeek: 1,
  maxRunMinutes: 30,
  maxRunsPerDay: 3,
  enabled: true,
  nextRunAt: Date.now() + 3600000,
  createdAt: 1,
  updatedAt: 1,
};
let saved: HostAutomation | undefined;
const at = Date.now();
const sampleRuns: AutomationRun[] = [
  {
    id: "run-input",
    automationId: "fixture-review",
    trigger: "scheduled",
    scheduledFor: at - 120_000,
    createdAt: at - 120_000,
    startedAt: at - 110_000,
    status: "running",
    needsInput: true,
    sessionId: "session-input",
  },
  {
    id: "run-running",
    automationId: "fixture-review",
    trigger: "event",
    scheduledFor: at - 600_000,
    createdAt: at - 600_000,
    startedAt: at - 590_000,
    status: "running",
    sessionId: "session-running",
  },
  {
    id: "run-ok",
    automationId: "fixture-review",
    trigger: "scheduled",
    scheduledFor: at - 3_600_000,
    createdAt: at - 3_600_000,
    startedAt: at - 3_590_000,
    completedAt: at - 3_500_000,
    status: "succeeded",
    sessionId: "session-ok",
  },
  {
    id: "run-failed",
    automationId: "fixture-review",
    trigger: "manual",
    scheduledFor: at - 86_400_000,
    createdAt: at - 86_400_000,
    startedAt: at - 86_390_000,
    completedAt: at - 86_300_000,
    status: "failed",
    error:
      "Fixture failure: the selected model was unavailable and the run ended before the first message could be sent to the agent, so no changes were made.",
  },
  {
    id: "run-skipped",
    automationId: "fixture-review",
    trigger: "scheduled",
    scheduledFor: at - 2 * 86_400_000,
    createdAt: at - 2 * 86_400_000,
    status: "skipped",
    error: "The previous run was still active.",
  },
  {
    id: "run-cancelled",
    automationId: "fixture-review",
    trigger: "scheduled",
    scheduledFor: at - 3 * 86_400_000,
    createdAt: at - 3 * 86_400_000,
    startedAt: at - 3 * 86_400_000,
    completedAt: at - 3 * 86_400_000 + 30_000,
    status: "cancelled",
    sessionId: "session-cancelled",
  },
  {
    id: "run-pending",
    automationId: "fixture-review",
    trigger: "scheduled",
    scheduledFor: at + 60_000,
    createdAt: at,
    status: "pending",
  },
];
let runReads = 0;
let releaseRuns: () => void = () => {};
const runsHeld = new Promise<void>((resolve) => (releaseRuns = resolve));
const calls: { command: string; args: Record<string, unknown> }[] = [];
const control = {
  holdSave: false,
  remoteAvailable: false,
  finishSave: null as null | ((error?: string) => void),
  releaseRuns: () => releaseRuns(),
};
Object.assign(window, {
  automationFixtureCalls: calls,
  automationFixtureControl: control,
  __TAURI_INTERNALS__: {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args: structuredClone(args) });
      if (command === "default_cwd") return "C:/fixture/home";
      if (command === "plugin:event|listen") return 1;
      if (!offlineHostMode && command === "remote_machines")
        return partialHostMode
          ? [fixtureHost, structuredClone(remoteMachine)]
          : connectedMode
            ? [fixtureHost, connectedHost]
            : [fixtureHost];
      if (!offlineHostMode && command === "local_host_connect") return fixtureHost;
      if (
        command === "remote_request" &&
        (args.machineId === fixtureHost.id ||
          (connectedMode && args.machineId === connectedHost.id))
      ) {
        const connected = args.machineId === connectedHost.id;
        const input = (args.params ?? {}) as Record<string, unknown>;
        switch (args.method) {
          case "environment.describe":
            return {
              environmentId: (connected ? connectedHost : fixtureHost).environmentId,
              capabilities: [
                // Only this computer's Host has the added events and project-scan.
                ...(connected ? [] : ["automations.events.v1", "automations.project-scan"]),
                "automations.recipes",
                "automations",
                "automations.room.v1",
                "automations.triggers.v1",
                "automations.project-tasks",
                "work.session.v1",
                "models.routing.v1",
              ],
            };
          case "projects.list":
            return [connected ? connectedProject : hostProject];
          case "modelRouting.get":
            return {
              state: {
                version: 1,
                updatedAt: 1,
                entries: [
                  {
                    id: "fixture-model",
                    harness: "claude",
                    model: "claude:fixture",
                    modelSettings: {},
                    unknownLimit: "use",
                  },
                ],
                pools: [],
                roles: {},
                delegation: { global: {}, providers: {}, accounts: {} },
              },
            };
          case "modelRouting.status":
            return { entries: [{ entryId: "fixture-model", leftPercent: 80 }] };
          case "automations.list":
            if (emptyMode || partialHostMode) return saved ? [structuredClone(saved)] : [];
            return [
              structuredClone(hostAutomation),
              ...(workScope
                ? [
                    {
                      ...hostAutomation,
                      id: "fixture-steward",
                      name: "Review code health",
                      template: { kind: "project-scan", sourceStewardId: "health-steward" },
                    },
                    {
                      ...hostAutomation,
                      id: "fixture-general",
                      name: "Daily briefing",
                      projectId: "",
                      lastRunStatus: "pending",
                    },
                  ]
                : []),
              ...Array.from({ length: manyMode ? 8 : 0 }, (_, index) => ({
                ...structuredClone(hostAutomation),
                id: `fixture-extra-${index}`,
                name: `Extra review ${index + 1}`,
              })),
            ];
          case "automations.stopRun": {
            const target = sampleRuns.find((run) => run.id === input.runId);
            if (target) target.cancellationRequested = true;
            return target ?? { id: String(input.runId ?? ""), status: "cancelled" };
          }
          case "automations.delete":
            throw new Error("Fixture must cancel deletion");
          case "automations.runs":
            runReads++;
            if (runsMode === "slow") await runsHeld;
            if (runsMode === "error" && runReads === 1)
              throw new Error("Fixture: run history is unavailable right now");
            if (!runsMode && !hostWork) return [];
            return sampleRuns.map((run) => ({
              ...run,
              automationId: hostAutomation.id,
              ...(hostWork ? { taskId: `task-${run.id}` } : {}),
            }));
          case "automations.preview":
            return { timeZone: "UTC", nextRunAt: at + 3600000 };
          case "automations.propose":
            return {
              operationId: input.operationId,
              projectId: hostProject.id,
              name: "Project review",
              instruction: "Review fixture activity and report findings",
              schedule: {
                scheduleKind: "daily",
                minute: 0,
                time: "09:00",
                dayOfWeek: 1,
              },
              timeZone: "Europe/Istanbul",
              outputTarget: "projectTask",
              confirmationRequired: true,
              preview: { timeZone: "Europe/Istanbul", nextRunAt: at + 3600000 },
            };
          case "automations.save": {
            if (control.holdSave) {
              await new Promise<void>((resolve, reject) => {
                control.finishSave = (error) => {
                  control.finishSave = null;
                  if (error) reject(new Error(error));
                  else resolve();
                };
              });
            }
            const incoming = input.automation as Record<string, unknown>;
            if (
              incoming.expectedConfiguration &&
              JSON.stringify(incoming.expectedConfiguration) !== JSON.stringify(hostAutomation)
            )
              throw new Error("Automation changed. Reload before saving.");
            const { expectedConfiguration: _expected, ...configuration } = incoming;
            hostAutomation = HostAutomationSchema.parse({
              ...configuration,
              createdAt: hostAutomation.createdAt,
              updatedAt: hostAutomation.updatedAt + 1,
              nextRunAt: at + 3600000,
            });
            if (emptyMode && !connected) saved = hostAutomation;
            return structuredClone(hostAutomation);
          }
          default:
            throw new Error(`Unexpected Work automation fixture operation: ${String(args.method)}`);
        }
      }
      if (command === "remote_machines")
        return offlineHostMode ? [structuredClone(remoteMachine)] : [];
      if (command === "remote_request" && args.machineId === remoteMachine.id) {
        if (args.method === "environment.describe") {
          if (!control.remoteAvailable) throw new Error("Fixture: tailm is unreachable");
          return { capabilities: ["automations"] };
        }
        if (args.method === "automations.list" || args.method === "projects.list") return [];
        throw new Error(`Unexpected fixture Host operation: ${String(args.method)}`);
      }
      if (command.endsWith("_status")) return { connected: false };
      if (command.startsWith("plugin:")) return null;
      return [];
    },
  },
});
document.documentElement.classList.toggle(
  "theme-light",
  new URLSearchParams(location.search).get("theme") === "light",
);
setHarnessModels("claude", [{ id: "claude:fixture", harness: "claude", name: "Demo agent" }]);
const source = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: () => true,
  probed: () => true,
  refresh: () => {},
};
void languageReady
  .then(() => setLanguagePreference("en"))
  .then(() => {
    createRoot(document.getElementById("root")!).render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ModelSourceContext.Provider value={source}>
          <AutomationProposalDialog />
          <div className="flex h-dvh min-h-0 min-w-0 flex-col bg-background-base text-content">
            {new URLSearchParams(location.search).has("triggerDensity") ? (
              <div className="p-3">
                <TriggerRow
                  trigger={createAutomationTrigger("tasks", "task_blocked")}
                  cwd=""
                  onChange={() => {}}
                  onRemove={() => {}}
                />
              </div>
            ) : (
              <AutomationsView
                cwd="C:/fixture/project"
                recents={
                  connectedMode
                    ? [
                        { path: "C:/fixture/project", openedAt: 2 },
                        { path: "remote://fixture-connected-environment/srv/shop", openedAt: 1 },
                      ]
                    : []
                }
                onLaunchAssistant={async (launch) => {
                  (window as unknown as { assistantLaunch: unknown }).assistantLaunch = launch;
                }}
                onOpenSession={() => {}}
                onOpenBackgroundSession={() => {}}
              />
            )}
          </div>
        </ModelSourceContext.Provider>
      </QueryClientProvider>,
    );
    if (new URLSearchParams(location.search).has("proposal")) {
      openAutomationProposal(
        newSession("claude", "C:/fixture/project"),
        "Review this project daily at 09:00",
      );
    }
  });
