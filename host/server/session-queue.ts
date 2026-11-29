import { crewManagedSession } from "../crews/crew-managed-session";
import { hostModelRoutingService } from "../model-routing/runtime";
import { hostProviderAccounts } from "../providers/provider-accounts";
import { QueueDrainer, queueRowCommands } from "../sessions/queue-drainer";
import { createUsageLimitFailover } from "../sessions/usage-limit-failover";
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
  /** Sends the head of a queue nobody holds the drain lease for. */
  const queueDrainer = new QueueDrainer(
    dependencies.sessionQueues,
    {
      outsideScope: (action) => dependencies.engine.store.db.outsideScope(action),
      ready: async (id) => {
        try {
          // Agent input does not authorize migrating a Native conversation.
          // Its existing desktop queue consumer retains delivery ownership.
          const head = (await dependencies.sessionQueues.get(id)).messages[0];
          if (
            (head?.id.startsWith("agent_message_") || head?.id.startsWith("session_control_")) &&
            !(await dependencies.inHost(id))
          )
            return false;
          return (
            (await dependencies.queueSessionKnown(id)) !== "running" &&
            !(await dependencies.engine.busyReason(id)) &&
            !(await hostRuns(id)) &&
            !(await usageLimited(id))
          );
        } catch {
          return false;
        }
      },
      send: async (id, row) => {
        const commands = queueRowCommands(
          id,
          row,
          (await dependencies.engine.store.session(id)).session,
        );
        const sendAll = async () => {
          for (const command of commands) await dependencies.engine.command(command);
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
  const usageLimitFailover = createUsageLimitFailover({
    engine: dependencies.engine,
    withWriters: (_id, run) => run(),
    workRecords: async (id) => {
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
      return [
        ...(crew ? [{ sessionId: id }] : []),
        ...tasks,
        ...epics,
        ...stewards,
        ...runs.flat(),
      ];
    },
    accounts: () => hostProviderAccounts(),
    limits: (target) =>
      readUsageLimits(hostUsageLimitsDeps(dependencies.engine.store.environmentId), target),
    models: () => dependencies.models(),
    routing: () => hostModelRoutingService(dependencies.engine.store),
  });
  dependencies.engine.onSettled = async (id, outcome) => {
    await dependencies.touchSessionWorkspace(id);
    await queueDrainer.settled(id, outcome);
    // Not awaited: the engine releases this turn only after the callback returns.
    void dependencies.engine.store.db
      .outsideScope(() => usageLimitFailover.settled(id, outcome))
      .catch((error: unknown) => console.warn("Usage limit failover failed", error));
  };
  // A turn found running at startup was cut short: its queue waits for the owner.
  for (const id of dependencies.engine.recoveredInterrupted)
    await queueDrainer.settled(id, {
      interrupted: true,
      reason: "Host restarted. This turn was interrupted; inspect its work before continuing.",
    });
  dependencies.engine.onUnblocked = () => queueDrainer.kickWaiting();
  return {
    hostRuns,
    usageLimits,
    usageLimited,
    queueDrainer,
  };
}
