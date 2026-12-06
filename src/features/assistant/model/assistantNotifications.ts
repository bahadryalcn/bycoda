import type {
  AssistantNotification,
  AssistantRequest,
  AssistantSnapshot,
} from "../../../shared/model/host-contracts/assistant";

type Ports = {
  request(input: AssistantRequest): Promise<unknown>;
  deliver(
    notification: AssistantNotification,
    projectPath?: string,
    projectPaths?: string[],
  ): Promise<boolean>;
  projectPath(id: string): Promise<string | undefined>;
  lead(): Promise<boolean>;
  current(id: string): Promise<AssistantNotification | undefined>;
  storage?: Pick<Storage, "getItem" | "setItem">;
};
const KEY = "bycoda.assistant.notification-ack-pending.v1";
const MAX_DELIVERIES_PER_CHECK = 5;
const PROJECTLESS_DESKTOP_KINDS: ReadonlySet<AssistantNotification["kind"]> = new Set([
  "budget.exhausted",
  "reminder",
]);

/** Persist successful native outcomes before retrying a failed Host acknowledgement. */
/** The only snapshot fields delivery reads, so callers can pass a narrow selection. */
export type AssistantNotificationInput = {
  profile: Pick<AssistantSnapshot["profile"], "enabled" | "setupComplete">;
  notifications?: readonly (Pick<
    NonNullable<AssistantSnapshot["notifications"]>[number],
    "id" | "eligible"
  > &
    Record<string, unknown>)[];
};

/** The full notification from an already-polled snapshot; delivery never requests a snapshot per notification. */
export function currentNotification(snapshot: AssistantSnapshot | null | undefined, id: string) {
  return snapshot?.profile.enabled && snapshot.profile.setupComplete
    ? snapshot.notifications?.find((notification) => notification.id === id)
    : undefined;
}

export class AssistantNotificationDelivery {
  private delivered = new Set<string>();
  private running = false;
  constructor(private ports: Ports) {
    try {
      const stored: unknown = JSON.parse(ports.storage?.getItem(KEY) ?? "[]");
      if (Array.isArray(stored))
        this.delivered = new Set(
          stored
            .filter((id): id is string => typeof id === "string" && id.length <= 200)
            .slice(-1000),
        );
    } catch {
      /* Retain in-memory deduplication when storage is unavailable. */
    }
  }
  private save() {
    try {
      this.ports.storage?.setItem(KEY, JSON.stringify([...this.delivered].slice(-1000)));
    } catch {
      /* Never repeat a known delivered notification in this process. */
    }
  }
  private async acknowledge(id: string) {
    try {
      await this.ports.request({ op: "notifications.ack", id });
      this.delivered.delete(id);
      this.save();
    } catch {
      /* Next poll retries only the acknowledgement. */
    }
  }
  async check(snapshot: AssistantNotificationInput) {
    if (this.running) return;
    this.running = true;
    try {
      if (!(await this.ports.lead())) return;
      const handled = new Set(this.delivered);
      for (const id of Array.from(this.delivered)) await this.acknowledge(id);
      if (!snapshot.profile.enabled || !snapshot.profile.setupComplete) return;
      const projectPaths = new Map<string, Promise<string | undefined>>();
      const resolveProjectPath = (id: string) => {
        let pending = projectPaths.get(id);
        if (!pending) {
          pending = this.ports.projectPath(id);
          projectPaths.set(id, pending);
        }
        return pending;
      };
      let deliveredCount = 0;
      for (const candidate of snapshot.notifications ?? []) {
        if (deliveredCount >= MAX_DELIVERIES_PER_CHECK) break;
        if (!candidate.eligible || handled.has(candidate.id)) continue;
        const notification = await this.ports.current(candidate.id);
        if (!notification?.eligible) continue;
        const projectIds =
          notification.projectIds ??
          (notification.projectId ? [notification.projectId] : undefined);
        if (!projectIds && !PROJECTLESS_DESKTOP_KINDS.has(notification.kind)) continue;
        const paths = await Promise.all((projectIds ?? []).map(resolveProjectPath));
        if (paths.some((path) => !path)) continue;
        const verifiedPaths = paths as string[];
        // Lead ownership can change while resolving an authoritative project.
        if (!(await this.ports.lead())) return;
        if (!(await this.ports.deliver(notification, verifiedPaths[0], verifiedPaths))) continue;
        deliveredCount++;
        this.delivered.add(notification.id);
        this.save();
        await this.acknowledge(notification.id);
      }
    } finally {
      this.running = false;
    }
  }
}
