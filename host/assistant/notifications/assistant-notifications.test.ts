import { expect, it } from "vitest";
import type {
  AssistantEffectivePresence,
  AssistantProfile,
} from "../../../src/shared/model/host-contracts/assistant";
import { assistantPushAllowed } from "../../push/push-assistant";
import type { PushRecipient } from "../../push/push-store";
import { readAssistantNotifications, type PendingNotification } from "./assistant-notifications";

const noon = new Date(2026, 0, 5, 12).getTime();
const night = new Date(2026, 0, 5, 23).getTime();
const profile = {
  enabled: true,
  setupComplete: true,
  quietStart: 22,
  quietEnd: 7,
  notificationAway: "urgent",
  notificationPresent: "urgent",
} as unknown as AssistantProfile;
const followed = { kind: "session", id: "s1", title: "Pac-Man", requestedBy: "assistant" } as const;

async function read(
  kind: PendingNotification["kind"],
  presence: AssistantEffectivePresence,
  options: { now?: number; followed?: boolean } = {},
) {
  const row: PendingNotification = {
    id: `tracked:session:s1:${kind}`,
    kind,
    title: "Session: Pac-Man",
    body: "Body",
    createdAt: noon,
    projectId: "project",
    projectIds: ["project"],
    ...(options.followed === false ? {} : { followed }),
  };
  const [item] = await readAssistantNotifications(profile, {
    db: { prepare: () => ({ all: async () => [{ value: JSON.stringify({ value: row }) }] }) },
    presence: async () => presence,
    now: () => options.now ?? noon,
    manualPolicy: async () => ({ enabled: false, projectIds: [] }),
    profile: async () => profile,
    jobWaitingApprovals: async () => false,
    safeOutput: async (text: string) => text,
  } as unknown as Parameters<typeof readAssistantNotifications>[1]);
  return item;
}
const phone = (urgentDuringQuiet: boolean) =>
  ({ events: { assistant: true }, assistantUrgentDuringQuiet: urgentDuringQuiet }) as PushRecipient;

it("pushes followed job.waiting while the owner is away, and keeps the internal marker private", async () => {
  const item = await read("job.waiting", "away");
  expect(item).toMatchObject({ eligible: true, urgent: true });
  expect(item).not.toHaveProperty("followed");
  expect(assistantPushAllowed(item, phone(false))).toBe(true);
});

it("pushes followed job.waiting during quiet hours to every phone, but not to dnd or present owners", async () => {
  const item = await read("job.waiting", "away", { now: night });
  expect(item).toMatchObject({ eligible: true, deferredReason: null, urgent: true });
  expect(assistantPushAllowed(item, phone(true))).toBe(true);
  expect(assistantPushAllowed(item, phone(false))).toBe(true);
  expect(await read("job.waiting", "dnd", { now: night })).toMatchObject({
    deferredReason: "dnd",
  });
  expect(await read("job.waiting", "present", { now: night })).toMatchObject({
    deferredReason: "quiet",
  });
});

it("pushes followed job.done when away, but not in quiet hours or while present", async () => {
  expect(await read("job.done", "away")).toMatchObject({ eligible: true });
  const quiet = await read("job.done", "away", { now: night });
  expect(quiet).toMatchObject({ eligible: false, deferredReason: "quiet" });
  expect(assistantPushAllowed(quiet, phone(true))).toBe(false);
  expect(await read("job.done", "present")).toMatchObject({ eligible: false });
});

it("keeps an unfollowed job.done deferred under the urgent-only away policy", async () => {
  expect(await read("job.done", "away", { followed: false })).toMatchObject({
    eligible: false,
    deferredReason: "away",
  });
});
