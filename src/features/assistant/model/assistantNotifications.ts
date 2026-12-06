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
/** Eligible notifications one check examines; rows the desktop cannot show (a muted or removed
 * project, a refused banner) are passed over instead of holding the queue. */
export const ASSISTANT_NOTIFICATION_CANDIDATES = 20;
/** Banners one check shows at most. */
const DELIVERIES_PER_CHECK = 5;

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
      let shown = 0;
      const candidates = (snapshot.notifications ?? [])
        .filter((candidate) => candidate.eligible && !handled.has(candidate.id))
        .slice(0, ASSISTANT_NOTIFICATION_CANDIDATES);
      for (const candidate of candidates) {
        if (shown >= DELIVERIES_PER_CHECK) break;
        const notification = await this.ports.current(candidate.id);
        if (!notification?.eligible) continue;
        const projectIds =
          notification.projectIds ??
          (notification.projectId ? [notification.projectId] : undefined);
        // Budget alerts, reminders and Room automation reports (kind `reminder`) belong to no
        // project; any other project-less notification may be an unscoped private summary.
        if (
          !projectIds &&
          notification.kind !== "budget.exhausted" &&
          notification.kind !== "reminder"
        )
          continue;
        const paths = await Promise.all((projectIds ?? []).map((id) => this.ports.projectPath(id)));
        if (paths.some((path) => !path)) continue;
        const verifiedPaths = paths as string[];
        // Lead ownership can change while resolving an authoritative project.
        if (!(await this.ports.lead())) return;
        if (!(await this.ports.deliver(notification, verifiedPaths[0], verifiedPaths))) continue;
        shown++;
        this.delivered.add(notification.id);
        this.save();
        await this.acknowledge(notification.id);
      }
    } finally {
      this.running = false;
    }
  }
}
