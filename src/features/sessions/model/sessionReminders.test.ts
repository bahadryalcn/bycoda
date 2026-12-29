// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import {
  clearReminders,
  listRemoteReminders,
  ReminderEditError,
  reminderSessionId,
  reminderSupport,
  reminderTime,
  setReminders,
  supportsReminders,
  useRemindersSupport,
  type ReminderSupport,
} from "./sessionReminders";

const host = vi.hoisted(() => ({
  request: vi.fn(),
  local: vi.fn(),
  capabilities: vi.fn(),
  cachedCapabilities: vi.fn<(environmentId: string) => string[] | undefined>(),
  suspended: vi.fn<(environmentId: string) => boolean>(() => false),
  capabilityListeners: new Set<() => void>(),
  pollingListeners: new Set<() => void>(),
  recoveredListeners: new Set<(env: string) => void>(),
}));
vi.mock("../../connections/public/connections", () => ({
  classifyCommandFailure: (error: unknown) =>
    error instanceof Error && /unknown|interrupted|lost/i.test(error.message)
      ? "uncertain"
      : "definitive",
  cachedRemoteCapabilities: host.cachedCapabilities,
  remoteMachineFor: async (environmentId: string) => ({ id: "machine-" + environmentId }),
  remoteRequest: host.request,
  remoteSessionFor: (id: string) => (id === "tab" ? "shared" : undefined),
  loadRemoteCapabilities: host.capabilities,
  subscribeRemoteCapabilities: (listener: () => void) => {
    host.capabilityListeners.add(listener);
    return () => host.capabilityListeners.delete(listener);
  },
}));
vi.mock("../../connections/public/remoteHealth", () => ({
  isBackgroundPollingSuspended: host.suspended,
  subscribeBackgroundPollingState: (listener: () => void) => {
    host.pollingListeners.add(listener);
    return () => host.pollingListeners.delete(listener);
  },
  subscribeRemoteRecovered: (listener: (env: string) => void) => {
    host.recoveredListeners.add(listener);
    return () => host.recoveredListeners.delete(listener);
  },
}));
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: host.local }));

it("keeps namesakes on different Hosts distinct and sends only Host ids, including bound tabs", async () => {
  host.capabilities.mockResolvedValue(["sessionReminders.v1"]);
  const office = reminderSessionId({ cwd: "remote://office/work", id: "tab" });
  const studio = reminderSessionId({ cwd: "remote://studio/work", id: "shared" });
  expect(office).toBe(reminderSessionId({ cwd: "remote://office/work", id: "shared" }));
  expect(office).not.toBe(studio);
  const nested = reminderSessionId({ cwd: "remote://office/work", id: "saved/thread:1" });
  expect(nested).not.toContain("/");
  await clearReminders([nested]);
  expect(host.request).toHaveBeenLastCalledWith(
    "machine-office",
    "sessionReminders.clear",
    { sessionIds: ["saved/thread:1"] },
    false,
    true,
    "office",
  );
  await setReminders(["shared", office, studio], 1234);
  expect(host.local).toHaveBeenCalledExactlyOnceWith(
    "sessionReminders.set",
    { sessionIds: ["shared"], dueAt: 1234 },
    true,
  );
  for (const owner of ["office", "studio"])
    expect(host.request).toHaveBeenCalledWith(
      "machine-" + owner,
      "sessionReminders.set",
      { sessionIds: ["shared"], dueAt: 1234 },
      false,
      true,
      owner,
    );
  await clearReminders([office], 1234);
  expect(host.request).toHaveBeenLastCalledWith(
    "machine-office",
    "sessionReminders.clear",
    { sessionIds: ["shared"], expectedDueAt: 1234 },
    false,
    true,
    "office",
  );
  expect(host.local).toHaveBeenCalledTimes(1);
});

it("does not invoke an unsupported reminder RPC or fall back to this computer", async () => {
  host.cachedCapabilities.mockReturnValue(undefined);
  host.suspended.mockReturnValue(false);
  expect(reminderSupport({ cwd: "remote://old/work" })).toBe("pending");
  expect(supportsReminders({ cwd: "remote://old/work" })).toBe(false);

  host.cachedCapabilities.mockReturnValue([]);
  expect(reminderSupport({ cwd: "remote://old/work" })).toBe("unsupported");
  expect(supportsReminders({ cwd: "remote://old/work" })).toBe(false);

  host.suspended.mockReturnValue(true);
  expect(reminderSupport({ cwd: "remote://old/work" })).toBe("disconnected");
  expect(supportsReminders({ cwd: "remote://old/work" })).toBe(false);
  host.suspended.mockReturnValue(false);

  host.capabilities.mockResolvedValue([]);
  host.request.mockClear();
  host.local.mockClear();
  expect(await listRemoteReminders("old")).toBeNull();
  await expect(
    clearReminders([reminderSessionId({ cwd: "remote://old/work", id: "shared" })]),
  ).rejects.toThrow(/Update bycoda.*Settings/i);
  expect(host.request).not.toHaveBeenCalled();
  expect(host.local).not.toHaveBeenCalled();

  // Mixed local + unsupported remote fails preflight before any local or remote writes.
  await expect(
    setReminders(["local-1", reminderSessionId({ cwd: "remote://old/work", id: "shared" })], 1234),
  ).rejects.toThrow(/Update bycoda.*Settings/i);
  expect(host.request).not.toHaveBeenCalled();
  expect(host.local).not.toHaveBeenCalled();
});

it("reports confirmed versus failed or uncertain owner groups on mixed set and clear", async () => {
  host.capabilities.mockResolvedValue(["sessionReminders.v1"]);
  host.local.mockReset().mockResolvedValue({});
  host.request.mockReset().mockRejectedValueOnce(new Error("Host rejected request: busy"));

  const office = reminderSessionId({ cwd: "remote://office/work", id: "shared" });
  const setErr = await setReminders(["local-1", office], 1234).catch((error) => error);
  expect(setErr).toBeInstanceOf(ReminderEditError);
  expect((setErr as ReminderEditError).outcomes).toEqual([
    expect.objectContaining({ owner: undefined, sessionIds: ["local-1"], status: "confirmed" }),
    expect.objectContaining({ owner: "office", sessionIds: ["shared"], status: "failed" }),
  ]);

  host.local.mockReset().mockResolvedValue({});
  host.request.mockReset().mockRejectedValueOnce(new Error("RPC_WS_INTERRUPTED: reply lost"));
  const clearErr = await clearReminders(["local-1", office], 1234).catch((error) => error);
  expect(clearErr).toBeInstanceOf(ReminderEditError);
  expect((clearErr as ReminderEditError).outcomes).toEqual([
    expect.objectContaining({ owner: undefined, sessionIds: ["local-1"], status: "confirmed" }),
    expect.objectContaining({ owner: "office", sessionIds: ["shared"], status: "uncertain" }),
  ]);
  expect(host.local).toHaveBeenCalledExactlyOnceWith(
    "sessionReminders.clear",
    { sessionIds: ["local-1"], expectedDueAt: 1234 },
    true,
  );
  expect(host.request).toHaveBeenCalledExactlyOnceWith(
    "machine-office",
    "sessionReminders.clear",
    { sessionIds: ["shared"], expectedDueAt: 1234 },
    false,
    true,
    "office",
  );
});

describe("reminder presets", () => {
  it("uses elapsed hours across midnight", () => {
    const now = new Date(2026, 8, 11, 23, 45);
    expect(reminderTime("reminder:1h", now)).toBe(new Date(2026, 8, 12, 0, 45).getTime());
    expect(reminderTime("reminder:3h", now)).toBe(now.getTime() + 10_800_000);
  });

  it("never schedules this evening in the past", () => {
    expect(reminderTime("reminder:evening", new Date(2026, 8, 11, 17, 59))).toBe(
      new Date(2026, 8, 11, 18).getTime(),
    );
    expect(reminderTime("reminder:evening", new Date(2026, 8, 11, 18))).toBeNull();
    expect(reminderTime("reminder:evening", new Date(2026, 8, 11, 23))).toBeNull();
  });

  it("uses local 9am tomorrow across a year boundary", () => {
    expect(reminderTime("reminder:tomorrow", new Date(2026, 11, 31, 21))).toBe(
      new Date(2027, 0, 1, 9).getTime(),
    );
  });

  it.each([
    [11, 14], // Friday -> Monday
    [13, 14], // Sunday -> Monday
    [14, 21], // Monday -> next Monday, even before 9am
  ])("chooses next Monday from September %i", (day, monday) => {
    expect(reminderTime("reminder:next-week", new Date(2026, 8, day, 8))).toBe(
      new Date(2026, 8, monday, 9).getTime(),
    );
  });

  it("rejects unknown and cancel actions", () => {
    expect(reminderTime("reminder:cancel")).toBeNull();
    expect(reminderTime("unknown")).toBeNull();
  });
});

it("marks unreachable or missing remote machines disconnected and clears failure on recovery", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const cache = new Map<string, string[]>();
  host.suspended.mockReturnValue(false);
  host.cachedCapabilities.mockImplementation((env) => cache.get(env));
  host.capabilities
    .mockReset()
    .mockRejectedValueOnce(new Error("SSH unreachable"))
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(async (env: string) => {
      const caps = ["sessionReminders.v1"];
      cache.set(env, caps);
      host.capabilityListeners.forEach((listener) => listener());
      return caps;
    });

  let state: ReminderSupport | null = null;
  function Probe({ cwd }: { cwd: string }) {
    state = useRemindersSupport([{ cwd }], true);
    return null;
  }
  try {
    // Unreachable machine: rejected loadRemoteCapabilities moves state from pending to disconnected.
    await act(async () => root.render(createElement(Probe, { cwd: "remote://unreachable/work" })));
    await vi.waitFor(() => expect(state).toBe("disconnected"));
    expect(reminderSupport({ cwd: "remote://unreachable/work" })).toBe("disconnected");

    // Missing machine: loadRemoteCapabilities resolving undefined also becomes disconnected.
    await act(async () => root.render(createElement(Probe, { cwd: "remote://missing/work" })));
    await vi.waitFor(() => expect(state).toBe("disconnected"));
    expect(reminderSupport({ cwd: "remote://missing/work" })).toBe("disconnected");

    // Recovery on unreachable machine clears the failure and resolves to supported.
    await act(async () => root.render(createElement(Probe, { cwd: "remote://unreachable/work" })));
    await act(async () => {
      host.recoveredListeners.forEach((listener) => listener("unreachable"));
    });
    await vi.waitFor(() => expect(state).toBe("supported"));
    expect(reminderSupport({ cwd: "remote://unreachable/work" })).toBe("supported");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
