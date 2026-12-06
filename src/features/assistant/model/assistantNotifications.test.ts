// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type {
  AssistantNotification,
  AssistantSnapshot,
} from "../../../shared/model/host-contracts/assistant";
import { AssistantNotificationDelivery, currentNotification } from "./assistantNotifications";
const notification: AssistantNotification = {
  id: "event-one",
  kind: "job.done",
  title: "Finished",
  body: "A job finished",
  createdAt: 1,
  eligible: true,
  deferredReason: null,
  projectId: "project-one",
};
const snapshot = {
  profile: { enabled: true, setupComplete: true },
  notifications: [notification],
} as AssistantSnapshot;
beforeEach(() => localStorage.clear());
function fixture() {
  const request = vi.fn(async () => ({ ok: true })),
    deliver = vi.fn(
      async (
        _notification: AssistantNotification,
        _projectPath?: string,
        _projectPaths?: string[],
      ) => true,
    ),
    lead = vi.fn(async () => true),
    projectPath = vi.fn(async (_id: string): Promise<string | undefined> => "/work/app"),
    current = vi.fn(
      async (_id: string): Promise<AssistantNotification | undefined> => notification,
    );
  const ports = { request, deliver, lead, projectPath, current, storage: localStorage };
  return { ...ports, ports, pump: new AssistantNotificationDelivery(ports) };
}
it("reads the full notification from the polled snapshot and only for an enabled, set-up profile", () => {
  expect(currentNotification(snapshot, "event-one")).toEqual(notification);
  expect(currentNotification(snapshot, "missing")).toBeUndefined();
  expect(
    currentNotification(
      {
        ...snapshot,
        profile: { enabled: false, setupComplete: true } as AssistantSnapshot["profile"],
      },
      "event-one",
    ),
  ).toBeUndefined();
  expect(currentNotification(null, "event-one")).toBeUndefined();
});
it("retries only acknowledgement after native success, including a new bridge instance", async () => {
  const f = fixture();
  f.request.mockRejectedValueOnce(new Error("Host disconnected"));
  await f.pump.check(snapshot);
  expect(f.deliver).toHaveBeenCalledOnce();
  const restarted = new AssistantNotificationDelivery(f.ports);
  await restarted.check(snapshot);
  expect(f.deliver).toHaveBeenCalledOnce();
  expect(f.request).toHaveBeenCalledTimes(2);
});
it("leaves native suppression and deferred events unacknowledged", async () => {
  const f = fixture();
  f.deliver.mockResolvedValue(false);
  await f.pump.check(snapshot);
  expect(f.request).not.toHaveBeenCalled();
  await f.pump.check({
    ...snapshot,
    notifications: [{ ...notification, eligible: false, deferredReason: "dnd" }],
  });
  expect(f.deliver).toHaveBeenCalledOnce();
});
it("rechecks current Host eligibility, project identity and lead ownership before delivery", async () => {
  const f = fixture();
  f.current.mockResolvedValueOnce({ ...notification, eligible: false, deferredReason: "quiet" });
  await f.pump.check(snapshot);
  expect(f.deliver).not.toHaveBeenCalled();
  f.projectPath.mockResolvedValueOnce(undefined!);
  await f.pump.check(snapshot);
  expect(f.deliver).not.toHaveBeenCalled();
  f.lead.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await f.pump.check(snapshot);
  expect(f.deliver).not.toHaveBeenCalled();
});
it("serializes overlapping checks while actual native delivery is pending", async () => {
  const f = fixture();
  let finish!: (value: boolean) => void;
  f.deliver.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = f.pump.check(snapshot);
  await vi.waitFor(() => expect(f.deliver).toHaveBeenCalledOnce());
  await f.pump.check(snapshot);
  expect(f.deliver).toHaveBeenCalledOnce();
  finish(true);
  await first;
  expect(f.request).toHaveBeenCalledWith({ op: "notifications.ack", id: "event-one" });
});
it("resolves every contributing project and does not deliver a partial or unknown private summary", async () => {
  const f = fixture();
  const multi = { ...notification, projectIds: ["project-one", "project-two"] };
  f.current.mockResolvedValue(multi);
  f.projectPath.mockImplementation(async (id) => (id === "project-one" ? "/one" : "/two"));
  await f.pump.check({ ...snapshot, notifications: [multi] });
  expect(f.deliver).toHaveBeenCalledWith(multi, "/one", ["/one", "/two"]);
  const missing = fixture();
  missing.current.mockResolvedValue(multi);
  missing.projectPath.mockResolvedValue(undefined!);
  await missing.pump.check({ ...snapshot, notifications: [multi] });
  expect(missing.deliver).not.toHaveBeenCalled();
  const legacy = fixture();
  const summary = { ...notification, kind: "briefing" as const, projectId: undefined };
  legacy.current.mockResolvedValue(summary);
  await legacy.pump.check({ ...snapshot, notifications: [summary] });
  expect(legacy.deliver).not.toHaveBeenCalled();
});

it("delivers project-less reminders on desktop and acknowledges them", async () => {
  const f = fixture();
  const reminder: AssistantNotification = {
    id: "reminder:1",
    kind: "reminder",
    title: "Reminder",
    body: "Call Sam",
    createdAt: 2,
    eligible: true,
    deferredReason: null,
  };
  f.current.mockResolvedValue(reminder);
  await f.pump.check({ ...snapshot, notifications: [reminder] });
  expect(f.deliver).toHaveBeenCalledWith(reminder, undefined, []);
  expect(f.request).toHaveBeenCalledWith({ op: "notifications.ack", id: "reminder:1" });
});

it("does not let five ineligible, refused, or undeliverable notifications block a sixth deliverable banner", async () => {
  const f = fixture();
  const items: AssistantNotification[] = [
    ...Array.from({ length: 5 }, (_, i) => ({
      ...notification,
      id: `ineligible-${i}`,
      eligible: false,
      deferredReason: "settings" as const,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      ...notification,
      id: `muted-${i}`,
      projectId: "muted-project",
      eligible: true,
      deferredReason: null,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      ...notification,
      id: `missing-project-${i}`,
      projectId: "gone-project",
      eligible: true,
      deferredReason: null,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      ...notification,
      id: `legacy-briefing-${i}`,
      kind: "briefing" as const,
      projectId: undefined,
      eligible: true,
      deferredReason: null,
    })),
    {
      ...notification,
      id: "urgent-failure",
      kind: "job.failed",
      projectId: "project-one",
      eligible: true,
      deferredReason: null,
    },
  ];
  const byId = new Map(items.map((item) => [item.id, item]));
  f.current.mockImplementation(async (id: string) => byId.get(id));
  f.projectPath.mockImplementation(async (id: string) =>
    id === "gone-project" ? undefined : `/work/${id}`,
  );
  f.deliver.mockImplementation(async (item: AssistantNotification) => item.id === "urgent-failure");

  await f.pump.check({ ...snapshot, notifications: items });

  expect(f.deliver).toHaveBeenCalledWith(byId.get("urgent-failure"), "/work/project-one", [
    "/work/project-one",
  ]);
  // Only the actually delivered notification is acknowledged; muted/refused rows stay pending for phone/Telegram.
  expect(f.request).toHaveBeenCalledTimes(1);
  expect(f.request).toHaveBeenCalledWith({ op: "notifications.ack", id: "urgent-failure" });
  // Per-check projectPath cache avoids repeating RPCs for the same projectId.
  expect(f.projectPath).toHaveBeenCalledTimes(3);
});

it("still caps actual desktop deliveries at five per check", async () => {
  const f = fixture();
  const items: AssistantNotification[] = Array.from({ length: 7 }, (_, i) => ({
    ...notification,
    id: `deliverable-${i}`,
    eligible: true,
    deferredReason: null,
  }));
  const byId = new Map(items.map((item) => [item.id, item]));
  f.current.mockImplementation(async (id: string) => byId.get(id));

  await f.pump.check({ ...snapshot, notifications: items });
  expect(f.deliver).toHaveBeenCalledTimes(5);
  expect(f.request).toHaveBeenCalledTimes(5);

  await f.pump.check({ ...snapshot, notifications: items.slice(5) });
  expect(f.deliver).toHaveBeenCalledTimes(7);
  expect(f.request).toHaveBeenCalledTimes(7);
});

it("does not let five already-delivered notifications awaiting ack retry block a sixth new banner", async () => {
  const f = fixture();
  const pendingAck = Array.from({ length: 5 }, (_, i) => ({
    ...notification,
    id: `pending-ack-${i}`,
    eligible: true,
    deferredReason: null,
  }));
  const sixth: AssistantNotification = {
    ...notification,
    id: "sixth-new",
    kind: "job.failed",
    eligible: true,
    deferredReason: null,
  };
  const all = [...pendingAck, sixth];
  const byId = new Map(all.map((item) => [item.id, item]));
  f.current.mockImplementation(async (id: string) => byId.get(id));
  // First check delivers the 5 items while Host ack is temporarily failing.
  f.request.mockRejectedValue(new Error("Host offline"));
  await f.pump.check({ ...snapshot, notifications: pendingAck });
  expect(f.deliver).toHaveBeenCalledTimes(5);

  // Next check retries ack (still failing), skips the 5 already-delivered items, and still delivers the 6th.
  await f.pump.check({ ...snapshot, notifications: all });
  expect(f.deliver).toHaveBeenCalledTimes(6);
  expect(f.deliver).toHaveBeenLastCalledWith(sixth, "/work/app", ["/work/app"]);
});
