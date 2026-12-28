import { dirname } from "node:path";
import { version } from "../../package.json";
import type { QueuedMessage } from "../../src/features/sessions/model/session";
import {
  canSteerQueuedHeadIntoBackground,
  queuedHeadWaitsForSubagents,
  queuedSteerRoute,
} from "../../src/features/sessions/model/messageQueue";
import { crewManagedSession } from "../crews/crew-managed-session";
import { hostModelRoutingService } from "../model-routing/runtime";
import { hostProviderAccounts } from "../providers/provider-accounts";
import { QueueDrainer, queueRowCommands } from "../sessions/queue-drainer";
import { createStoppedProbe, waitsForOwner } from "../sessions/queue-ready";
import { reconcileSteerClaims, steerBlockReader } from "../sessions/steer-reconcile";
import { assertSubagentTarget } from "../sessions/subagent-message";
import { refuseRelayResend } from "../sessions/relay-resend";
import { resumeAfterUpdate } from "../sessions/update-resume";
import { currentChatTarget } from "../providers/current-target";
import { createUsageLimitFailover, isOrdinaryChat } from "../sessions/usage-limit-failover";
import { readUsageLimits } from "../usage/limits-report";
import type { ServerBindings } from "./bindings";
import { hostUsageLimitsDeps } from "./usage-limits-deps";
export async function createSessionQueueRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "featureMeta"
    | "sessionQueues"
    | "queueSessionKnown"
    | "touchSessionWorkspace"
    | "inHost"
    | "tasks"
    | "epics"
    | "stewards"
    | "automations"
    | "models"
  >,
  publish: (runtime: Awaited<ReturnType<typeof createSessionQueueRuntime>>) => void,
) {
  publish({
    get hostRuns() {
      return hostRuns;
    },
    get usageLimits() {
      return usageLimits;
    },
    get usageLimited() {
      return usageLimited;
    },
    get queueDrainer() {
      return queueDrainer;
    },
    get resumeUpdatedTurns() {
      return resumeUpdatedTurns;
    },
  });

  const hostRuns = async (id: string) => {
    try {
      return (await dependencies.engine.store.sessionStatus(id)) === "running";
    } catch {
      return false;
    }
  };
  /** Whether a conversation waits for the owner to answer a usage limit, read again only when it moved. */
  const usageLimits = new Map<string, { key: string; limited: boolean }>();
  const usageLimited = async (id: string): Promise<Awaited<boolean>> => {
    const key = `${(await dependencies.engine.store.sessionRevision(id)) ?? ""}`;
    const known = usageLimits.get(id);
    if (known?.key === key) return known.limited;
    const limited = !!(await dependencies.featureMeta(id)).session.usageLimit;
    usageLimits.delete(id);
    usageLimits.set(id, { key, limited });
    while (usageLimits.size > 256) usageLimits.delete(usageLimits.keys().next().value!);
    return limited;
  };
  const stoppedConversation = createStoppedProbe({
    revision: (id) => dependencies.engine.store.sessionRevision(id),
    session: (id) => dependencies.engine.store.session(id),
  });
  const backgroundSteerTarget = async (id: string, row: QueuedMessage) => {
    const target = await dependencies.engine.backgroundSteerRun(id);
    if (!target) return undefined;
    const session = {
      ...target.session,
      busy: true,
      queuedMessages: [row],
      queueStatus: "active" as const,
    };
    if (!canSteerQueuedHeadIntoBackground(session)) return undefined;
    if (queuedSteerRoute(session, row, false) !== "join") return undefined;
    return target;
  };
  /** Sends the head of a queue nobody holds the drain lease for. */
  const queueDrainer = new QueueDrainer(
    dependencies.sessionQueues,
    {
      outsideScope: (action) => dependencies.engine.store.db.outsideScope(action),
      ready: async (id) => {
        try {
          // Agent input does not authorize migrating a Native conversation.
          // Its existing desktop queue consumer retains delivery ownership.
          const { messages, steeredRows } = await dependencies.sessionQueues.get(id);
          const head = messages[0];
          if (
            (head?.id.startsWith("agent_message_") || head?.id.startsWith("session_control_")) &&
            !(await dependencies.inHost(id))
          )
            return false;
          // A stopped or interrupted conversation takes no subagent report (a child's result):
          // it goes out with the owner's next message.
          if (await waitsForOwner(messages, () => stoppedConversation(id))) return false;
          if (
            (await dependencies.queueSessionKnown(id)) !== "running" &&
            !(await dependencies.engine.busyReason(id)) &&
            !(await hostRuns(id)) &&
            !(await usageLimited(id))
          )
            // A message queued for after the subagents waits for the last one; a steer whose
            // turn ended first does not.
            return !(
              head &&
              queuedHeadWaitsForSubagents(head) &&
              !steeredRows?.includes(head.id) &&
              (await dependencies.engine.store.delegatedChildRunning(id))
            );
          return !!head && !!(await backgroundSteerTarget(id, head));
        } catch {
          return false;
        }
      },
      send: async (id, row) => {
        const steerTarget = await backgroundSteerTarget(id, row);
        if (steerTarget) {
          assertSubagentTarget(row.author, steerTarget.session);
          if (!row.author) refuseRelayResend(row.text, steerTarget.session);
          if (!(await dependencies.engine.steerQueuedRow(id, steerTarget.runId, row.id)))
            throw new Error("This turn is still running");
          await dependencies.touchSessionWorkspace(id);
          return "steered";
        }
        const { session } = await dependencies.engine.store.session(id);
        assertSubagentTarget(row.author, session);
        // Its author is gone, so it would reach the main agent as someone else's message.
        if (!row.author) refuseRelayResend(row.text, session);
        const ownerText =
          !row.author && !!(await dependencies.sessionQueues.rowSource(id, row.id))?.owner;
        const commands = queueRowCommands(id, row, session, ownerText);
        // A row without an author is not always the owner's. `ownerRow` names the row, and the
        // engine checks the stored one before its text counts as theirs.
        const sendAll = async () => {
          for (const command of commands)
            await dependencies.engine.command(
              command,
              undefined,
              row.author ? {} : { ownerRow: row.id },
            );
        };
        // A system-authored row (delegation notice) is stamped on the transcript block,
        // so it never renders or counts as owner input.
        if (row.author) await dependencies.engine.withMessageAuthor(row.author, sendAll);
        else await sendAll();
        await dependencies.touchSessionWorkspace(id);
      },
      transaction: async (action) =>
        await dependencies.engine.store.transaction(action, "critical"),
    },
    Date.now,
    false,
  );
  /** Everything that runs a conversation for the owner and handles its own interruptions. */
  const workRecords = async (id: string): Promise<unknown[]> => {
    const [crew, tasks, epics, stewards, automations] = await Promise.all([
      crewManagedSession(dependencies.engine.store, id),
      dependencies.tasks.list(),
      dependencies.epics.list(),
      dependencies.stewards.list(),
      dependencies.automations.list(),
    ]);
    const runs = await Promise.all(
      automations.map((automation) => dependencies.automations.runs(automation.id)),
    );
    return [...(crew ? [{ sessionId: id }] : []), ...tasks, ...epics, ...stewards, ...runs.flat()];
  };
  const resumeUpdatedTurns = () =>
    resumeAfterUpdate({
      dataDir: dirname(dependencies.engine.store.attachmentDir),
      version,
      engine: dependencies.engine,
      queues: dependencies.sessionQueues,
      isOrdinaryChat: (value) => isOrdinaryChat(value, { workRecords }),
    });
  const usageLimitFailover = createUsageLimitFailover({
    engine: dependencies.engine,
    withWriters: (_id, run) => run(),
    workRecords,
    accounts: () => hostProviderAccounts(),
    limits: (target) =>
      readUsageLimits(hostUsageLimitsDeps(dependencies.engine.store.environmentId), target),
    models: (waitFor) => dependencies.models(undefined, false, false, { waitFor }),
    routing: () => hostModelRoutingService(dependencies.engine.store),
  });
  dependencies.engine.onSettled = async (id, outcome) => {
    await dependencies.touchSessionWorkspace(id);
    await queueDrainer.settled(id, outcome);
    // A subagent's end may release its parent's queue.
    queueDrainer.kickWaiting();
    // Not awaited: the engine releases this turn only after the callback returns.
    void dependencies.engine.store.db
      .outsideScope(() => usageLimitFailover.settled(id, outcome))
      .catch((error: unknown) => console.warn("Usage limit failover failed", error));
  };
  // A steer the Host had claimed before it stopped is settled from its transcript block.
  await reconcileSteerClaims(
    dependencies.sessionQueues,
    steerBlockReader((id) => dependencies.engine.store.session(id)),
  );
  // A turn found running at startup was cut short: its queue waits for the owner.
  for (const id of dependencies.engine.recoveredInterrupted)
    await queueDrainer.settled(id, {
      interrupted: true,
      reason: "Host restarted. This turn was interrupted; inspect its work before continuing.",
    });
  dependencies.engine.onUnblocked = () => queueDrainer.kickWaiting();
  dependencies.engine.currentTarget = (value) =>
    currentChatTarget(
      dependencies.engine.store,
      (waitFor) => dependencies.models(undefined, false, false, { waitFor }),
      value,
    );
  // The engine promotes steer rows from this queue; an owner edit or removal wakes it too.
  dependencies.engine.steerQueue = dependencies.sessionQueues;
  const drainerKick = dependencies.sessionQueues.onChange;
  dependencies.sessionQueues.onChange = (id) => {
    drainerKick?.(id);
    dependencies.engine.kickSteers(id);
  };
  return {
    hostRuns,
    usageLimits,
    usageLimited,
    queueDrainer,
    resumeUpdatedTurns,
  };
}
