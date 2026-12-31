// @vitest-environment happy-dom
import { defaultNotificationSettings } from "@bycoda/account-contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useNotificationSettings } from "./useAccountData";
import { ACCOUNT_CONTEXT } from "../model/testFixtures";
import { isChannelOn, setChannel, setDailySummaryTime } from "../model/notificationSettingsModel";
import { loadNotificationEvents } from "../../notifications/model/notificationEvents";
import { loadDailySummaryTime } from "../../notifications/model/dailySummarySettings";
const mocks = vi.hoisted(() => ({ put: vi.fn(), get: vi.fn() }));
vi.mock("./useAccount", () => ({
  useAccountState: () => ({ phase: "signed-in", context: ACCOUNT_CONTEXT }),
}));
vi.mock("../model/accountService", () => ({
  accountController: () => ({
    api: () => ({
      getNotificationSettings: mocks.get,
      putNotificationSettings: mocks.put,
    }),
    handleFailure: async () => {},
    getState: () => ({ phase: "signed-in", context: ACCOUNT_CONTEXT }),
  }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it("keeps saving visible through serialized changes and permits recovery", async () => {
  mocks.get.mockResolvedValue(defaultNotificationSettings());
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(
    ["account", ACCOUNT_CONTEXT.user.id, "notifications"],
    defaultNotificationSettings(),
  );
  let hook!: ReturnType<typeof useNotificationSettings>;
  function Probe() {
    hook = useNotificationSettings();
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let first!: (value: ReturnType<typeof defaultNotificationSettings>) => void;
  let second!: (error: Error) => void;
  mocks.put
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          second = reject;
        }),
    )
    .mockResolvedValue(defaultNotificationSettings());
  const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
  try {
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client }, createElement(Probe)));
      await flush();
    });
    await act(async () => {
      hook.save.mutate((current) => ({ ...current, pushShowDetails: true }));
      hook.save.mutate((current) => ({ ...current, pushShowDetails: false }));
      await flush();
    });
    expect(mocks.put).toHaveBeenCalledTimes(1);
    expect(hook.save.isPending).toBe(true);
    await act(async () => {
      first(defaultNotificationSettings());
      await flush();
    });
    expect(mocks.put).toHaveBeenCalledTimes(2);
    expect(hook.save.isPending).toBe(true);
    await act(async () => {
      second(new Error("save failed"));
      await flush();
    });
    expect(hook.save.isPending).toBe(false);
    expect(hook.save.isError).toBe(true);
    await act(async () => {
      hook.save.mutate((current) => ({ ...current, pushShowDetails: true }));
      await flush();
    });
    expect(hook.save.isError).toBe(false);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
});

it("merges missing desktop choices, rolls back failures and preserves a desktop edit through a phone save", async () => {
  localStorage.clear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = ["account", ACCOUNT_CONTEXT.user.id, "notifications"];
  let server = defaultNotificationSettings();
  mocks.get.mockImplementation(async () => server);
  mocks.put.mockReset().mockImplementation(async ({ body }) => (server = body));
  let hook!: ReturnType<typeof useNotificationSettings>;
  function Probe() {
    hook = useNotificationSettings();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const cached = () => client.getQueryData<typeof server>(key)!;
  const change = (settings: typeof server) => setChannel(settings, "agent.finished", "os", false);
  const run = async (update: typeof change) => {
    await act(async () => {
      hook.save.mutate(update);
      await vi.waitFor(() => expect(client.isMutating()).toBe(0));
    });
  };
  try {
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client }, createElement(Probe))),
    );
    await vi.waitFor(() => expect(cached()).toBeDefined());
    expect(isChannelOn(cached(), "summary.daily", "os")).toBe(true);
    const storage = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new Error("quota");
    });
    try {
      await run(change);
      expect(mocks.put).not.toHaveBeenCalled();
      expect(isChannelOn(cached(), "agent.finished", "os")).toBe(true);
    } finally {
      storage.mockRestore();
    }
    mocks.put.mockRejectedValueOnce(new Error("offline"));
    await run(change);
    expect(loadNotificationEvents().finished).toBe(true);
    expect(isChannelOn(cached(), "agent.finished", "os")).toBe(true);
    await run(change);
    expect(loadNotificationEvents().finished).toBe(false);
    await run((s) => setDailySummaryTime(s, "13:47"));
    server = setChannel(server, "announcement.published", "push", true);
    await run((s) => setChannel(s, "agent.finished", "push", false));
    await act(async () => {
      await hook.query.refetch();
    });
    expect(cached()).toEqual(server);
    expect(isChannelOn(cached(), "agent.finished", "os")).toBe(false);
    expect(isChannelOn(cached(), "agent.finished", "push")).toBe(false);
    expect(isChannelOn(cached(), "announcement.published", "push")).toBe(true);
    expect(loadDailySummaryTime()).toBe("13:47");
  } finally {
    await act(async () => root.unmount());
    client.clear();
    localStorage.clear();
  }
});
