import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { SocialAccount, SocialJob } from "../../../src/features/social/model/social";
import type { SocialAdapter } from "../../../src/integrations/social/adapter";
import { HostStore } from "../../store";
import type { SocialActionModule } from "../core/social-actions";
import type { SocialServiceApi } from "../core/social-service-api";
import type { SocialPrincipal } from "../social";
import { publishedAt } from "../execution/public-time";
import { SocialAudienceStore } from "../store/social-audience-store";
import type { PublishingBackgroundContext } from "./publishing-background";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Monday, 2026-12-07 09:00 UTC. */
export const PUBLISHED = Date.UTC(2026, 11, 7, 9);

const cleanups: (() => Promise<void>)[] = [];
export async function cleanMetricFixtures() {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

export function youtubeAccount(overrides: Partial<SocialAccount> = {}): SocialAccount {
  return {
    id: "yt",
    platform: "youtube",
    platformId: "UC1",
    name: "Channel",
    accountType: "channel",
    scopes: [
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/youtube.force-ssl",
      "https://www.googleapis.com/auth/youtube.upload",
    ],
    accessApproved: true,
    connected: true,
    connection: "oauth",
    paused: false,
    executorId: "host-1",
    grants: { p1: ["read", "publish", "comment"] },
    createdAt: 1,
    ...overrides,
  };
}

/** `index` gives the post its own valid video id. */
export function videoJob(index: number, overrides: Partial<SocialJob> = {}): SocialJob {
  return {
    id: `job-${index}`,
    operationId: `op-${index}`,
    dedupeKey: `key-${index}`,
    accountId: "yt",
    projectIds: ["p1"],
    provider: "owner",
    kind: "publish",
    payload: { text: "A post", media: [] },
    status: "succeeded",
    scheduledAt: PUBLISHED,
    dispatchedAt: PUBLISHED,
    platformId: `video-${String(index).padStart(5, "0")}`,
    attempts: 1,
    createdAt: PUBLISHED,
    actorId: "owner",
    ...overrides,
  };
}

/** A real SQLite store with a stand-in service, so a restart keeps only what was stored. */
export async function metricFixture(
  input: { accounts?: SocialAccount[]; jobs?: SocialJob[] } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-metrics-"));
  const database = join(directory, "host.db");
  let hostStore = new HostStore(database);
  let store = new SocialAudienceStore(hostStore);
  await store.initialize();
  cleanups.push(async () => {
    await hostStore.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const clock = { value: PUBLISHED };
  const accounts = input.accounts ?? [youtubeAccount()];
  const jobs = input.jobs ?? [videoJob(1)];
  const settings: Record<string, string> = { sending: "true" };
  const read = vi.fn<NonNullable<SocialAdapter["getAnalytics"]>>(async (_account, _token, ids) =>
    Object.fromEntries(ids.map((id) => [id, { views: 100, likes: 10, comments: 2 }])),
  );
  const adapter = { getAnalytics: read } as unknown as SocialAdapter;
  const account = async (id: string) => accounts.find((item) => item.id === id)!;
  const enqueue = vi.fn<SocialServiceApi["enqueueOwnPostFollowUp"]>(async ({ parentJobId }) =>
    videoJob(900, { id: `follow-up-${parentJobId}` }),
  );
  const service = {
    account,
    accounts: async () => accounts,
    access: async (_principal: SocialPrincipal, id: string) => await account(id),
    project: async (_principal: SocialPrincipal, id: string) => ({ id }),
    policy: async () => ({}),
    setting: async (key: string) => settings[key],
    credentialFor: async () => ({ accessToken: "synthetic" }),
    adapterFor: () => adapter,
    publishedJobs: async (input: Parameters<SocialServiceApi["publishedJobs"]>[0]) =>
      jobs
        .filter(
          (job) =>
            job.accountId === input.accountId &&
            publishedAt(job) >= input.since &&
            publishedAt(job) <= clock.value,
        )
        .sort((a, b) => publishedAt(b) - publishedAt(a))
        .slice(0, input.limit),
    enqueueOwnPostFollowUp: enqueue,
  } satisfies Record<string, unknown> as unknown as SocialServiceApi;
  const background = (): PublishingBackgroundContext => ({
    service,
    store,
    now: () => clock.value,
    executorId: "host-1",
    current: () => true,
  });
  return {
    clock,
    accounts,
    jobs,
    settings,
    adapter,
    read,
    enqueue,
    background,
    get store() {
      return store;
    },
    call: async <T>(actions: SocialActionModule, name: string, value: Record<string, unknown>) =>
      (await actions[name].run(
        {
          service,
          store,
          now: () => clock.value,
          principal: { kind: "owner", actorId: "owner", provider: "owner" },
          operationId: "operation",
        },
        value,
      )) as T,
    restart: async () => {
      await hostStore.close();
      hostStore = new HostStore(database);
      store = new SocialAudienceStore(hostStore);
      await store.initialize();
    },
  };
}
