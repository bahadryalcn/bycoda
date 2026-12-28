import { installAssistantObservationProducers } from "../assistant/observations/assistant-observation-producers";
import { failureFields } from "../diagnostics/failure-fields";
import { createLogger } from "../diagnostics/logger";
import { hasActiveRpc, inflightRpcSummary } from "../diagnostics/loop-stall";
import { perfMetrics } from "../diagnostics/perf-metrics";
import { closeClips } from "../social/clips/clip-runtime";
import { startRuntimeSampler, stopRuntimeSampler } from "../diagnostics/request-trace";
import type { ServerBindings } from "./bindings";
import { bootPhase, readyWithin } from "./boot-phases";
import { openRequestSummary } from "./open-requests";
import {
  markSessionWorkCoverage,
  startSessionWork,
  stopSessionWork,
} from "../work/session-adapter";
import { guardUnhandledRejections } from "./support";
import { HOST_SHUTDOWN_DEADLINE_MS } from "../lifecycle-state";
import type { StoreDatabase, StoreRow } from "../store-db";

/**
 * Exit status of a shutdown that ran to its end. Service supervisors restart a Host that
 * exits non-zero, so a stop requested through the lifecycle endpoint exits zero even when a
 * drain failed (the failure is logged): a restart would undo the request and race the
 * requester's next step. Other reasons keep the failure status. A dead database worker
 * (`DATABASE_FAILED_STOP`) always exits non-zero: only a restart recovers the Host.
 */
export const DATABASE_FAILED_STOP = "database-failed";
export function shutdownExitCode(reason: string, failed: boolean): number {
  return reason === DATABASE_FAILED_STOP || (failed && reason !== "lifecycle") ? 1 : 0;
}

type ClosePromise = Promise<void> & { pendingDrains(): string[] };

/**
 * How long a stopping Host waits for open HTTP requests after it told them to stop. One that
 * ignores the abort held the whole stop until the forced exit, which skips the database close.
 */
export const REQUEST_DRAIN_MS = 10_000;

/**
 * Recovery services whose entry points await `ready` themselves, so a slow or wedged one
 * must not hold the Host's listen back: boot waits a bounded time and reports it degraded.
 */
const OPTIONAL_RECOVERY_SERVICES: ReadonlySet<string> = new Set([
  "provider-inbox",
  "social",
  "social-peers",
]);

/**
 * Hard stop for a drain that never settles: a dead listener must not keep the
 * process alive, so the service manager can restart from a clean state.
 * Returns a disarm function.
 */
export function armShutdownDeadline(
  pending: () => string[],
  options: {
    ms?: number;
    exitCode?: number;
    exit?: (code: number) => unknown;
    log?: (line: string) => void;
  } = {},
): () => void {
  const ms = options.ms ?? HOST_SHUTDOWN_DEADLINE_MS;
  const exitCode = options.exitCode ?? 1;
  const timer = setTimeout(() => {
    (options.log ?? console.error)(
      `Host shutdown exceeded ${Math.round(ms / 1000)}s; forcing exit. Pending: ${pending().join(", ") || "unknown"}.`,
    );
    (options.exit ?? process.exit)(exitCode);
  }, ms);
  return () => clearTimeout(timer);
}

const lifecycleLog = createLogger("host.lifecycle");

/**
 * Running work for the private lifecycle endpoint (update, quit and idle-stop checks).
 * Reads beside the writer queue: callers give up after a few seconds, and a busy queue
 * made a healthy Host look unverifiable. Undefined means unknown, never idle.
 *
 * Reads `session_state`, never `sessions`: checkpoint writes keep status and shell state
 * current only there, and `sessions` stores those columns after the full snapshot, so every
 * row's snapshot overflow pages had to be read. Desktop status probes ran this about once a
 * second, which kept one reader thread at 10–15% of a core (mostly kernel file reads) on a
 * 700 MB database. Both statements here use `session_state_running` or scan the small table.
 */
export async function readLifecycleActivity(
  db: StoreDatabase,
  withRunningSessions: boolean,
): Promise<{ activity: StoreRow; runningSessions?: StoreRow[] } | undefined> {
  try {
    // The request `end` listener runs outside the HTTP dispatch's scope exit.
    return await db.outsideScope(() =>
      db.readScope(async () => {
        const activity = await db
          .prepare(
            `SELECT
              (SELECT count(*) FROM session_state WHERE status='running') AS sessions,
              (SELECT count(*) FROM session_state WHERE shell_running=1) AS shells,
              (SELECT count(*) FROM automation_runs WHERE json_extract(value, '$.status')='running') AS automations`,
          )
          .get();
        if (!activity) throw new Error("Lifecycle activity returned no row.");
        if (!withRunningSessions) return { activity };
        const runningSessions = await db
          .prepare(
            `SELECT id, CASE WHEN json_valid(summary) THEN substr(json_extract(summary, '$.title'), 1, 160) END AS title
              FROM session_state WHERE status='running' ORDER BY updated_at DESC LIMIT 25`,
          )
          .all()
          .catch(() => undefined);
        return { activity, runningSessions };
      }),
    );
  } catch (error) {
    lifecycleLog.warn("lifecycle activity read failed", failureFields(error));
    return undefined;
  }
}

export async function createLifecycleRuntime(
  dependencies: Pick<
    ServerBindings,
    | "server"
    | "closing"
    | "engine"
    | "managed"
    | "queueDrainer"
    | "resumeUpdatedTurns"
    | "crews"
    | "pullRequestWatches"
    | "pullRequests"
    | "conversationDelegation"
    | "conversationSecrets"
    | "assistant"
    | "attachmentOwnership"
    | "mobileLan"
    | "mobileTailnet"
    | "desktopTls"
    | "lanDiscovery"
    | "social"
    | "liveStream"
    | "controls"
    | "websocket"
    | "nativeServiceUploads"
    | "unsubscribeChanges"
    | "unsubscribeAuthorization"
    | "unsubscribeAuthority"
    | "tasks"
    | "taskDeleted"
    | "previousTaskDelete"
    | "epics"
    | "epicDeleted"
    | "previousEpicDelete"
    | "automations"
    | "automationDeleted"
    | "previousAutomationDelete"
    | "stewards"
    | "stewardDeleted"
    | "previousStewardDelete"
    | "crewDefinitionDeleted"
    | "previousCrewDefinitionDeleted"
    | "crewAgentDeleted"
    | "previousCrewAgentDeleted"
    | "crewRunDeleted"
    | "previousCrewRunDeleted"
    | "subscriptionHub"
    | "bulkTransfers"
    | "transcriptImageGrants"
    | "attachmentUploadGrants"
    | "browserRuntime"
    | "localVoice"
    | "connections"
    | "voiceRelays"
    | "decisionModels"
    | "roomFiles"
    | "assistantKeepAwake"
    | "managedAssistantSessions"
    | "desktopControl"
    | "desktopHelper"
    | "previousOwnerInstructions"
    | "voiceSetup"
    | "pushNotifications"
    | "terminals"
    | "devServers"
    | "gitWatches"
    | "diagnostics"
    | "devicePreviews"
    | "deviceHost"
    | "sharedBrowser"
    | "conversationPreviews"
    | "bykitUpdater"
    | "headlessPages"
    | "logMonitors"
    | "tunnels"
    | "desktop"
    | "mobilePairing"
    | "conversationDesktop"
    | "hostNotes"
    | "xBrowser"
    | "requests"
    | "providerInbox"
    | "socialPeers"
    | "mcpHttp"
    | "observationCoverage"
    | "observationJournal"
    | "sideThreads"
    | "projectsService"
  > &
    Partial<Pick<ServerBindings, "studio">>,
  publish: (runtime: Awaited<ReturnType<typeof createLifecycleRuntime>>) => void,
) {
  publish({
    get releaseRejectionGuard() {
      return releaseRejectionGuard;
    },
    get startup() {
      return startup;
    },
    set startup(value: typeof startup) {
      startup = value;
    },
    get resourceClose() {
      return resourceClose;
    },
    set resourceClose(value: typeof resourceClose) {
      resourceClose = value;
    },
    get closeResources() {
      return closeResources;
    },
  });

  const releaseRejectionGuard = guardUnhandledRejections();
  let startup: Promise<void> = Promise.resolve();
  let resourceClose: ClosePromise | undefined;
  const pendingDrainLabels = new Set<string>();
  const startupLog = createLogger("host.startup");
  dependencies.server.on("listening", () => {
    if (dependencies.closing) return;
    const cancelBrowserPrewarm = dependencies.browserRuntime.schedulePrewarm(hasActiveRpc);
    dependencies.server.once("close", cancelBrowserPrewarm);
    startup = dependencies.engine.store.db.outsideScope(async () => {
      // Keep the actual startup promises owned through shutdown, even after a
      // deadline warning. Independent starts must not wait behind a hung peer.
      const step = async (name: string, action: () => unknown) => {
        if (dependencies.closing) return;
        const timer = setTimeout(() => {
          if (!dependencies.closing)
            console.warn(
              `Host background startup step "${name}" has not settled after 30 seconds.`,
            );
        }, 30_000);
        timer.unref();
        try {
          await action();
        } catch (error) {
          if (!dependencies.closing)
            startupLog.warn(`Host background startup step "${name}" failed.`, {
              step: name,
              ...failureFields(error),
            });
        } finally {
          clearTimeout(timer);
        }
      };
      await Promise.all([
        step("work", async () => {
          await markSessionWorkCoverage(dependencies.engine.store);
          startSessionWork(dependencies.engine.store);
        }),
        step("retention", () => dependencies.managed.retention.start()),
        step("queue-drainer", () => dependencies.queueDrainer.start()),
        step("update-resume", async () => {
          const resumed = await dependencies.resumeUpdatedTurns();
          if (resumed.length)
            lifecycleLog.info("continued conversations after an update", { count: resumed.length });
        }),
        step("crews", () => dependencies.crews.start()),
        step("pull-request-watches", () => dependencies.pullRequestWatches.start()),
        step("pull-requests", () => dependencies.pullRequests.start()),
        step("agent-communication", async () =>
          dependencies.conversationDelegation.communication.start(
            (wake) => dependencies.engine.store.subscribeChanges(wake),
            () => dependencies.conversationDelegation.resumePending(),
          ),
        ),
        step("conversation-secrets", () => dependencies.conversationSecrets.start()),
        step("assistant", () => dependencies.assistant.start()),
        step("perf-metrics", () => {
          perfMetrics.start();
          startRuntimeSampler();
        }),
        step("attachment-ownership", () => dependencies.attachmentOwnership.start()),
        step("mobile-lan", () => dependencies.mobileLan.start()),
        step("mobile-tailnet", () => dependencies.mobileTailnet.start()),
        step("desktop-tls", async () => {
          await dependencies.desktopTls.start();
          await dependencies.lanDiscovery.setEnabled(
            (await dependencies.desktopTls.status()).enabled,
          );
        }),
        step("automatic-tunnel", () => dependencies.tunnels.boot()),
        step("social", () => dependencies.social.start()),
        step("bykit-updater", () => dependencies.bykitUpdater.start()),
      ]);
    });
    void startup.catch((error: unknown) => {
      if (!dependencies.closing)
        startupLog.warn("Host background startup failed.", failureFields(error));
    });
  });
  // Node does not await EventEmitter listeners. The CLI and fixtures await this
  // same promise before closing the engine/actor; flags are set before any await.
  const closeResources = (): ClosePromise => {
    if (resourceClose) return resourceClose;
    dependencies.closing = true;
    stopSessionWork(dependencies.engine.store);
    releaseRejectionGuard();
    const closing = dependencies.engine.store.db.outsideScope(async () => {
      const pending: Promise<{ label: string; reason?: unknown }>[] = [];
      const drain = (name: string, action: () => unknown) => {
        pendingDrainLabels.add(name);
        let result: Promise<unknown>;
        try {
          result = Promise.resolve(action());
        } catch (error) {
          result = Promise.reject(error);
        }
        pending.push(
          result.then(
            () => {
              pendingDrainLabels.delete(name);
              return { label: name };
            },
            (reason: unknown) => {
              pendingDrainLabels.delete(name);
              return { label: name, reason };
            },
          ),
        );
      };
      // First, so no side question starts or gets a place while the rest shuts down.
      drain("sideThreads", () => dependencies.sideThreads.close());
      drain("projectClones", () => dependencies.projectsService.closeCloneJobs());
      drain("nativeAuthorityBootstrap", () =>
        dependencies.controls?.nativeAuthorityBootstrap?.close(),
      );
      drain("websocket", async () => await dependencies.websocket.close());
      drain("mcpHub", () => dependencies.mcpHttp.hub.shutdown());
      drain("nativeServiceUploads", () => dependencies.nativeServiceUploads.close());
      drain("listeners", () => {
        dependencies.unsubscribeChanges();
        dependencies.unsubscribeAuthorization();
        dependencies.unsubscribeAuthority();
        if (dependencies.tasks.onDelete === dependencies.taskDeleted)
          dependencies.tasks.onDelete = dependencies.previousTaskDelete;
        if (dependencies.epics.onDelete === dependencies.epicDeleted)
          dependencies.epics.onDelete = dependencies.previousEpicDelete;
        if (dependencies.automations.onDelete === dependencies.automationDeleted)
          dependencies.automations.onDelete = dependencies.previousAutomationDelete;
        if (dependencies.stewards.onDelete === dependencies.stewardDeleted)
          dependencies.stewards.onDelete = dependencies.previousStewardDelete;
        if (dependencies.crews.onDefinitionDeleted === dependencies.crewDefinitionDeleted)
          dependencies.crews.onDefinitionDeleted = dependencies.previousCrewDefinitionDeleted;
        if (dependencies.crews.onAgentDeleted === dependencies.crewAgentDeleted)
          dependencies.crews.onAgentDeleted = dependencies.previousCrewAgentDeleted;
        if (dependencies.crews.onRunDeleted === dependencies.crewRunDeleted)
          dependencies.crews.onRunDeleted = dependencies.previousCrewRunDeleted;
        dependencies.subscriptionHub.close();
        dependencies.bulkTransfers.close();
        dependencies.transcriptImageGrants.close();
        dependencies.attachmentUploadGrants.close();
      });
      drain("retention", () => dependencies.managed.retention.stop());
      drain("queueDrainer", async () => await dependencies.queueDrainer.close());
      drain("localVoice", () => dependencies.localVoice.close());
      drain("connections", () => dependencies.connections?.close());
      drain("voiceRelays", () => dependencies.voiceRelays.close());
      drain("decisionModels", () => dependencies.decisionModels.close());
      drain("assistant", () => dependencies.assistant.close());
      drain("assistantCommands", () => dependencies.roomFiles.folders.close());
      drain("assistantKeepAwake", () => dependencies.assistantKeepAwake.close());
      drain("managedAssistantSessions", () => dependencies.managedAssistantSessions.close());
      drain("desktopControl", () => dependencies.desktopControl.close());
      drain("desktopHelper", () => dependencies.desktopHelper.close());
      dependencies.engine.ownerInstructions = dependencies.previousOwnerInstructions;
      drain("voiceSetup", () => dependencies.voiceSetup.close());
      drain("pushNotifications", () => dependencies.pushNotifications.stop());
      drain("crews", () => dependencies.crews.close());
      drain("pullRequestWatches", () => dependencies.pullRequestWatches.close());
      drain("pullRequests", () => dependencies.pullRequests.close());
      drain("agentCommunication", () => dependencies.conversationDelegation.communication.close());
      drain("conversationSecrets", () => dependencies.conversationSecrets.close());
      drain("attachmentOwnership", () => dependencies.attachmentOwnership.close());
      drain("terminals", async () => await dependencies.terminals.close());
      drain("devServers", () => dependencies.devServers.close());
      drain("gitWatches", () => dependencies.gitWatches.close());
      drain("diagnostics", () => dependencies.diagnostics.close());
      drain("perfMetrics", () => {
        perfMetrics.close();
        stopRuntimeSampler();
      });
      drain("devicePreviews", async () => await dependencies.devicePreviews.dispose());
      drain("deviceHost", async () => await dependencies.deviceHost.dispose());
      drain("sharedBrowser", async () => await dependencies.sharedBrowser.close());
      drain("browserProfileSignIn", async () => await dependencies.sharedBrowser.profiles?.close());
      drain("studio", async () => await dependencies.studio?.close());
      drain("conversationPreviews", () => dependencies.conversationPreviews.close());
      drain("bykitUpdater", () => dependencies.bykitUpdater.close());
      // bykit's idle watcher runs from the bundled binary; closing frees it (and the runtime folder).
      drain("headlessPages", async () => await dependencies.headlessPages.closeAll());
      drain("logMonitors", async () => await dependencies.logMonitors.close());
      drain("tunnels", async () => await dependencies.tunnels.close());
      drain("desktop", async () => await dependencies.desktop.closeAsync());
      drain("desktopGroupLock", () => dependencies.desktop.live.groupLock.close());
      drain("mobilePairing", () => dependencies.mobilePairing.close());
      drain("mobileLan", async () => await dependencies.mobileLan.close());
      drain("mobileTailnet", async () => await dependencies.mobileTailnet.close());
      drain("lanDiscovery", async () => await dependencies.lanDiscovery.close());
      drain("desktopTls", async () => await dependencies.desktopTls.close());
      drain("conversationDesktop", () => dependencies.conversationDesktop.close());
      drain("hostNotes", async () => await dependencies.hostNotes.close());
      drain("social", async () => await dependencies.social.stop());
      drain("clips", async () => await closeClips(dependencies.social));
      drain("live streaming", () => dependencies.liveStream.close());
      drain("xBrowser", async () => await dependencies.xBrowser.stop(dependencies.social));
      // Attach rejection handlers immediately while startup is still settling.
      const drained = Promise.all(pending);
      let requestTimer: ReturnType<typeof setTimeout> | undefined;
      const requested = Promise.race([
        Promise.allSettled(dependencies.requests.keys()),
        new Promise<PromiseSettledResult<void>[]>((resolve) => {
          requestTimer = setTimeout(() => {
            const reason = new Error(
              `Requests still open after ${REQUEST_DRAIN_MS / 1000}s: ${openRequestSummary(dependencies.requests)}.`,
            );
            console.warn(`Host shutdown stopped waiting. ${reason.message}`);
            resolve([{ status: "rejected", reason }]);
          }, REQUEST_DRAIN_MS);
        }),
      ]).finally(() => {
        clearTimeout(requestTimer);
        pendingDrainLabels.delete("requests");
      });
      pendingDrainLabels.add("requests");
      pendingDrainLabels.add("startup");
      await startup.catch(() => {});
      pendingDrainLabels.delete("startup");
      // A start already inside an async phase must not register a late loop.
      dependencies.crews.stop();
      dependencies.attachmentOwnership.close();
      pendingDrainLabels.add("socialDispose");
      const socialDispose = Promise.resolve(dependencies.social.dispose()).then(
        () => {
          pendingDrainLabels.delete("socialDispose");
          return { label: "socialDispose" } as { label: string; reason?: unknown };
        },
        (reason: unknown) => {
          pendingDrainLabels.delete("socialDispose");
          return { label: "socialDispose", reason };
        },
      );
      const [drainedResults, socialResult, requestResults] = await Promise.all([
        drained,
        socialDispose,
        requested,
      ]);
      const failedLabels: string[] = [];
      const errors: unknown[] = [];
      for (const item of [...drainedResults, socialResult]) {
        if ("reason" in item) {
          failedLabels.push(item.label);
          errors.push(item.reason);
        }
      }
      for (const result of requestResults) {
        if (result.status === "rejected") {
          if (!failedLabels.includes("requests")) failedLabels.push("requests");
          errors.push(result.reason);
        }
      }
      if (errors.length)
        throw new AggregateError(
          errors,
          `Host resources did not all close cleanly (${failedLabels.join(", ")}).`,
        );
    });
    resourceClose = Object.assign(closing, {
      // The 0.7.46 update's forced exit said only "requests"; name the calls still open.
      pendingDrains: () =>
        [...pendingDrainLabels].map((label) => {
          const open =
            label === "requests"
              ? openRequestSummary(dependencies.requests)
              : label === "websocket"
                ? inflightRpcSummary()
                : "";
          return open ? `${label} (${open})` : label;
        }),
    });
    return resourceClose;
  };
  dependencies.server.on("close", () => {
    void closeResources().catch((error: unknown) =>
      console.warn(
        error instanceof AggregateError
          ? error.message
          : "Host resources did not all close cleanly.",
      ),
    );
  });
  try {
    // Each step logs its own time: this phase alone holds the Host's listen back.
    await bootPhase("recovery-managed", () =>
      dependencies.managed.recover(
        (id) => dependencies.tasks.reconcileDelivery(id),
        (name, work) => bootPhase(`recovery-managed-${name}`, work),
      ),
    );
    await bootPhase("recovery-services", () =>
      Promise.all(
        (
          [
            ["attachment-ownership", dependencies.attachmentOwnership.ready],
            ["provider-inbox", dependencies.providerInbox.ready],
            ["crews", dependencies.crews.ready],
            ["social", dependencies.social.ready],
            ["social-peers", dependencies.socialPeers.ready],
            ["mcp-tokens", dependencies.mcpHttp.tokens.ready],
            ["queue-drainer", dependencies.queueDrainer.ready],
            ["tasks", dependencies.tasks.ready],
            ["epics", dependencies.epics.ready],
          ] as const
        ).map(([name, ready]) =>
          bootPhase(`recovery-service-${name}`, () =>
            OPTIONAL_RECOVERY_SERVICES.has(name)
              ? readyWithin(`recovery-service-${name}`, ready)
              : ready,
          ),
        ),
      ),
    );
    dependencies.observationCoverage = await bootPhase("recovery-observations", () =>
      installAssistantObservationProducers(
        dependencies.engine.store,
        dependencies.observationJournal,
      ),
    );
  } catch (error) {
    await closeResources().catch(() => {});
    throw error;
  }
  return {
    releaseRejectionGuard,
    get startup() {
      return startup;
    },
    set startup(value: typeof startup) {
      startup = value;
    },
    get resourceClose() {
      return resourceClose;
    },
    set resourceClose(value: typeof resourceClose) {
      resourceClose = value;
    },
    closeResources,
  };
}
