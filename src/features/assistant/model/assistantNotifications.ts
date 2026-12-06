import type {
  AssistantNotification,
  AssistantRequest,
  AssistantSnapshot,
} from "../../../shared/model/host-contracts/assistant";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";

type Ports = {
  request(input: AssistantRequest): Promise<unknown>;
  deliver(
    notification: AssistantNotification,
    projectPath?: string,
    projectPaths?: string[],
  ): Promise<boolean>;
  /** Project id to path for every project the Host knows; read at most once per check. */
  projectPaths(): Promise<ReadonlyMap<string, string>>;
  lead(): Promise<boolean>;
  current(id: string): Promise<AssistantNotification | undefined>;
  storage?: Pick<Storage, "getItem" | "setItem">;
  now?: () => number;
};
const KEY = "bycoda.assistant.notification-ack-pending.v1";
/** Banners one check shows at most. */
const DELIVERIES_PER_CHECK = 5;
/** How long a row the desktop refused (event category off, muted or removed project) is passed
 * over before it is tried again, so a changed setting still lets it through. */
export const REFUSED_NOTIFICATION_RETRY_MS = 5 * 60_000;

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
  /** Rows this desktop could not show, with the monotonic time of the refusal. */
  private refused = new Map<string, number>();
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
      const now = (this.ports.now ?? monotonicNow)();
      const eligible = (snapshot.notifications ?? []).filter((candidate) => candidate.eligible);
      const present = new Set(eligible.map((candidate) => candidate.id));
      for (const [id, at] of this.refused)
        if (!present.has(id) || elapsedSince(at, now) >= REFUSED_NOTIFICATION_RETRY_MS)
          this.refused.delete(id);
      // Every eligible row is examined (the Host caps the list), so refused rows at the head
      // cannot keep later ones from the desktop.
      const candidates = eligible.filter(
        (candidate) => !handled.has(candidate.id) && !this.refused.has(candidate.id),
      );
      let projects: ReadonlyMap<string, string> | undefined;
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
        ) {
          this.refused.set(candidate.id, now);
          continue;
        }
        if (projectIds?.length && !projects) projects = await this.ports.projectPaths();
        const paths = (projectIds ?? []).map((id) => projects?.get(id));
        if (paths.some((path) => !path)) {
          this.refused.set(candidate.id, now);
          continue;
        }
        const verifiedPaths = paths as string[];
        // Lead ownership can change while resolving an authoritative project.
        if (!(await this.ports.lead())) return;
        if (!(await this.ports.deliver(notification, verifiedPaths[0], verifiedPaths))) {
          this.refused.set(candidate.id, now);
          continue;
        }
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
