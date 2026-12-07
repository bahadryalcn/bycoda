import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreDatabase } from "../store-db";
import {
  EXPO_RECEIPTS_URL,
  fetchExpoReceipts,
  sendExpoPush,
  type ExpoPushMessage,
  type ExpoReceiptsResult,
} from "./expo-push";
import { PushDeliveryError, PushNotifications } from "./push-service";
import { parsePushRegistration, PushDeviceStore } from "./push-store";

const warnings = vi.hoisted(() => [] as string[]);
vi.mock(import("../diagnostics/log-dedupe"), async (importOriginal) => ({
  ...(await importOriginal()),
  hostWarnDeduped: (message: string) => {
    warnings.push(message);
  },
}));

const TOKEN = "ExponentPushToken[receipt00001]";
const FCM_403 = {
  status: "error",
  message: `Unable to deliver to ${TOKEN}`,
  details: {
    error: "DeveloperError",
    fcm: {
      httpStatus: 403,
      response: `{"error":{"code":403,"message":"Permission denied for ${TOKEN}","status":"PERMISSION_DENIED","details":[{"reason":"CONSUMER_INVALID"}]}}`,
    },
  },
};

const databases: StoreDatabase[] = [];
beforeEach(() => {
  warnings.length = 0;
});
afterEach(async () => {
  vi.useRealTimers();
  for (const db of databases.splice(0)) await db.close();
});

async function phoneStore(platform: "android" | "ios" = "android") {
  const db = new StoreDatabase(":memory:");
  databases.push(db);
  await db.exec(
    "CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)",
  );
  await db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("phone", "phone", "phone");
  const store = new PushDeviceStore(db);
  await store.register(
    "phone",
    parsePushRegistration({
      pushToken: TOKEN,
      platform,
      title: "bycoda · Home PC",
      texts: { finished: "Agent finished", input: "Needs your input", failed: "Turn failed" },
      events: { finished: true, input: true, failed: true },
    }),
  );
  return store;
}

const receiptsOf = (entries: Record<string, unknown>, failure?: string) =>
  vi.fn(async (ids: readonly string[]): Promise<ExpoReceiptsResult> => {
    if (failure) return { receipts: new Map(), unavailable: [...ids], failure };
    const json = await fetchExpoReceipts(ids, (async () =>
      Response.json({ data: entries })) as unknown as typeof fetch);
    return json;
  });

function service(
  store: PushDeviceStore,
  receipts: ReturnType<typeof receiptsOf>,
  extra: Partial<ConstructorParameters<typeof PushNotifications>[0]> = {},
) {
  let clock = 0;
  const push = new PushNotifications({
    store,
    environmentId: "env-1",
    sessions: async () => [],
    send: async (messages) => ({
      unregistered: [],
      failed: 0,
      tickets: messages.map((message, index) => ({ id: `ticket-${index}`, to: message.to })),
    }),
    receipts,
    sleep: async () => {},
    testReceiptDelaysMs: [1, 1, 1],
    now: () => clock,
    ...extra,
  });
  return { push, advance: (ms: number) => (clock += ms) };
}

describe("sendExpoPush tickets", () => {
  it("returns the ticket ids of accepted messages only", async () => {
    const message: ExpoPushMessage = { to: TOKEN, data: {}, priority: "high" };
    const result = await sendExpoPush(
      [message, { ...message, to: "gone" }, { ...message, to: "odd" }],
      (async () =>
        Response.json({
          data: [
            { status: "ok", id: "a1b2-c3" },
            { status: "error", details: { error: "DeviceNotRegistered" } },
            { status: "ok", id: "not an id!" },
          ],
        })) as unknown as typeof fetch,
    );
    expect(result.tickets).toEqual([{ id: "a1b2-c3", to: TOKEN }]);
    expect(result.unregistered).toEqual(["gone"]);
  });
});

describe("fetchExpoReceipts", () => {
  it("returns sanitized outcomes without tokens or raw responses", async () => {
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      Response.json({
        data: {
          r1: { status: "ok" },
          r2: FCM_403,
          r3: {
            status: "error",
            details: {
              error: "InvalidCredentials",
              apns: { statusCode: 403, reason: "InvalidProviderToken" },
            },
          },
          r4: { status: "error", details: { error: "DeviceNotRegistered" } },
        },
      }),
    );
    const result = await fetchExpoReceipts(
      ["r1", "r2", "r3", "r4", "r5"],
      fetchImpl as unknown as typeof fetch,
    );
    expect(fetchImpl.mock.calls[0][0]).toBe(EXPO_RECEIPTS_URL);
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
      ids: ["r1", "r2", "r3", "r4", "r5"],
    });
    expect(fetchImpl.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(result.receipts)).toEqual({
      r1: { status: "ok" },
      r2: {
        status: "error",
        error: "DeveloperError",
        reason: "FCM 403 PERMISSION_DENIED",
        platform: "android",
      },
      r3: {
        status: "error",
        error: "InvalidCredentials",
        reason: "APNs 403 InvalidProviderToken",
        platform: "ios",
      },
      r4: { status: "error", error: "DeviceNotRegistered" },
    });
    expect(JSON.stringify([...result.receipts])).not.toContain("ExponentPushToken");
    expect(result.unavailable).toEqual([]);
  });

  it("reads in batches of 1000 and keeps going after a failed batch", async () => {
    const ids = Array.from({ length: 2_500 }, (_, index) => `id-${index}`);
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockImplementation(async (_url: unknown, init?: RequestInit) => {
        const asked = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
        return Response.json({
          data: Object.fromEntries(asked.map((id) => [id, { status: "ok" }])),
        });
      });
    const result = await fetchExpoReceipts(ids, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(result.unavailable).toHaveLength(1_000);
    expect(result.receipts.size).toBe(1_500);
    expect(result.failure).toBe("Expo receipts are unreachable");
  });

  it("reports a refused or unreadable request without throwing", async () => {
    const refused = await fetchExpoReceipts(
      ["a"],
      (async () => new Response("no", { status: 500 })) as unknown as typeof fetch,
    );
    expect(refused).toEqual({
      receipts: new Map(),
      unavailable: ["a"],
      failure: "Expo receipts rejected the request (500)",
    });
    const unreadable = await fetchExpoReceipts(
      ["a"],
      (async () => new Response("x", { status: 200 })) as unknown as typeof fetch,
    );
    expect(unreadable.failure).toBe("Expo receipts returned an unreadable response");
  });
});

describe("PushNotifications receipts", () => {
  it("logs a refused delivery with its platform and sanitized reason", async () => {
    const store = await phoneStore();
    const receipts = receiptsOf({ "ticket-0": FCM_403 });
    const { push, advance } = service(store, receipts);
    await push.remind([{ sessionId: "s", projectId: "p", title: "Due" }]);
    await push.checkReceipts();
    expect(receipts).not.toHaveBeenCalled();
    advance(60_000);
    await push.checkReceipts();
    expect(receipts).toHaveBeenCalledWith(["ticket-0"]);
    expect(warnings).toEqual([
      "Push notifications: Android delivery failed (DeveloperError: FCM 403 PERMISSION_DENIED)",
    ]);
    expect(warnings.join("\n")).not.toContain("ExponentPushToken");
    // Handled once: a later check does not ask again.
    advance(10 * 60_000);
    await push.checkReceipts();
    expect(receipts).toHaveBeenCalledTimes(1);
  });

  it("uses the registered platform when the receipt names none", async () => {
    const store = await phoneStore("ios");
    const receipts = receiptsOf({
      "ticket-0": { status: "error", details: { error: "MessageTooBig" } },
    });
    const { push, advance } = service(store, receipts);
    await push.remind([{ sessionId: "s", projectId: "p", title: "Due" }]);
    advance(60_000);
    await push.checkReceipts();
    expect(warnings).toEqual(["Push notifications: iOS delivery failed (MessageTooBig)"]);
  });

  it("forgets a token a receipt reports as not registered", async () => {
    const store = await phoneStore();
    const receipts = receiptsOf({
      "ticket-0": { status: "error", details: { error: "DeviceNotRegistered" } },
    });
    const { push, advance } = service(store, receipts);
    await push.remind([{ sessionId: "s", projectId: "p", title: "Due" }]);
    advance(60_000);
    await push.checkReceipts();
    expect(await store.recipients()).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("asks again for a receipt that is not ready, a bounded number of times", async () => {
    const store = await phoneStore();
    const receipts = receiptsOf({});
    const { push, advance } = service(store, receipts);
    await push.remind([{ sessionId: "s", projectId: "p", title: "Due" }]);
    for (let round = 0; round < 10; round++) {
      advance(60 * 60_000);
      await push.checkReceipts();
    }
    expect(receipts).toHaveBeenCalledTimes(5);
  });

  it("a failed receipt read never breaks delivery", async () => {
    const store = await phoneStore();
    const receipts = receiptsOf({}, "Expo receipts are unreachable");
    const sent: string[] = [];
    const { push, advance } = service(store, receipts, {
      send: async (messages) => {
        sent.push(...messages.map((message) => message.data.kind ?? ""));
        return {
          unregistered: [],
          failed: 0,
          tickets: messages.map((message, index) => ({
            id: `t-${sent.length}-${index}`,
            to: message.to,
          })),
        };
      },
    });
    await push.remind([{ sessionId: "s", projectId: "p", title: "Due" }]);
    advance(60_000);
    await expect(push.checkReceipts()).resolves.toBeUndefined();
    await push.remind([{ sessionId: "s", projectId: "p", title: "Again" }]);
    expect(sent).toEqual(["reminder", "reminder"]);
    expect(warnings).toEqual([
      "Push notifications: delivery receipts unavailable: Expo receipts are unreachable",
    ]);
    // A test push whose receipt cannot be read answers as sent, as before.
    expect(await push.test("phone", "Test")).toBe(true);
  });

  it("a thrown receipt reader is contained", async () => {
    const store = await phoneStore();
    const receipts = vi.fn(async (): Promise<ExpoReceiptsResult> => {
      throw new Error("boom");
    });
    const { push, advance } = service(store, receipts as unknown as ReturnType<typeof receiptsOf>);
    await push.remind([{ sessionId: "s", projectId: "p", title: "Due" }]);
    advance(60_000);
    await expect(push.checkReceipts()).resolves.toBeUndefined();
    expect(warnings).toEqual(["Push notifications: delivery receipts could not be checked: boom"]);
  });

  it("the test push reports a refused delivery from its own receipt", async () => {
    const store = await phoneStore();
    const receipts = vi
      .fn<(ids: readonly string[]) => Promise<ExpoReceiptsResult>>()
      .mockResolvedValueOnce({ receipts: new Map(), unavailable: [] })
      .mockImplementation(receiptsOf({ "ticket-0": FCM_403 }));
    const { push } = service(store, receipts as unknown as ReturnType<typeof receiptsOf>);
    const error = await push.test("phone", "Test").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PushDeliveryError);
    expect((error as Error).message).toBe(
      "Android delivery failed (DeveloperError: FCM 403 PERMISSION_DENIED)",
    );
    expect(receipts).toHaveBeenCalledTimes(2);
    // Reported once: the background check does not ask about it again.
    await push.checkReceipts();
    expect(receipts).toHaveBeenCalledTimes(2);
  });

  it("the test push answers sent when its receipt is ok or not ready", async () => {
    const store = await phoneStore();
    const ok = service(store, receiptsOf({ "ticket-0": { status: "ok" } }));
    expect(await ok.push.test("phone", "Test")).toBe(true);
    const pending = receiptsOf({});
    const late = service(store, pending);
    expect(await late.push.test("phone", "Test")).toBe(true);
    expect(pending).toHaveBeenCalledTimes(3);
    // Not ready yet: the background check still reads it later.
    late.advance(60_000);
    await late.push.checkReceipts();
    expect(pending).toHaveBeenCalledTimes(4);
  });

  it("the test push answers within the phone's request timeout even when receipts hang", async () => {
    const store = await phoneStore();
    let clock = 0;
    const deadlines: number[] = [];
    const receipts = vi.fn(
      async (ids: readonly string[], _fetch?: typeof fetch, deadlineMs = 15_000) => {
        // Hangs until its deadline, as an unanswered request would.
        deadlines.push(deadlineMs);
        clock += deadlineMs;
        return {
          receipts: new Map(),
          unavailable: [...ids],
          failure: "Expo receipts did not answer in time",
        };
      },
    );
    const push = new PushNotifications({
      store,
      environmentId: "env-1",
      sessions: async () => [],
      send: async (messages) => ({
        unregistered: [],
        failed: 0,
        tickets: messages.map((message) => ({ id: "ticket-0", to: message.to })),
      }),
      receipts,
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    });
    expect(await push.test("phone", "Test")).toBe(true);
    expect(clock).toBeLessThanOrEqual(8_000);
    expect(deadlines).toEqual([6_500]);
  });

  it("receipt timers do not keep the process alive and stop clears them", async () => {
    vi.useFakeTimers();
    const unref = vi.spyOn(globalThis, "setTimeout");
    const store = await phoneStore();
    const receipts = receiptsOf({ "ticket-0": FCM_403 });
    const { push, advance } = service(store, receipts, { pollMs: 3_600_000 });
    push.start();
    await push.remind([{ sessionId: "s", projectId: "p", title: "Due" }]);
    const timers = unref.mock.results.map((result) => result.value as { hasRef?: () => boolean });
    expect(timers.length).toBeGreaterThanOrEqual(2);
    for (const timer of timers) expect(timer.hasRef?.()).not.toBe(true);
    advance(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(receipts).toHaveBeenCalledTimes(1);
    await push.remind([{ sessionId: "s", projectId: "p", title: "Again" }]);
    push.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(receipts).toHaveBeenCalledTimes(1);
    unref.mockRestore();
  });
});
