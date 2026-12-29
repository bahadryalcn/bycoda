// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  invoke: vi.fn(),
  lead: true,
  locked: false,
  remote: vi.fn(),
  clear: vi.fn(),
  set: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: api.invoke, isTauri: () => false }));
vi.mock("../../../platform/tauri/workspaceWindows", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/workspaceWindows")>()),
  isLeadWindow: async () => api.lead,
}));
vi.mock("../../group-lock/model/groupLock", async (original) => ({
  ...(await original<typeof import("../../group-lock/model/groupLock")>()),
  isProjectLocked: () => api.locked,
}));
vi.mock("../../sessions/model/sessionReminders", async (original) => ({
  ...(await original<typeof import("../../sessions/model/sessionReminders")>()),
  listReminders: api.list,
  listRemoteReminders: api.remote,
  clearReminders: api.clear,
  setReminders: api.set,
}));
import { toast } from "../../../shared/ui/ToastRegion";
import { notifyRemindersChanged } from "../../../shared/lib/remindersChanged";
import { rememberNotificationProjects } from "../model/notificationProjects";
import {
  probeNotificationPermission,
  saveNotificationsEnabled,
  setWindowFocused,
} from "../model/notifications";
import { useSessionReminders } from "./useSessionReminders";

let root: Root;
const banners = () => api.invoke.mock.calls.filter(([name]) => name === "show_notification");
function Probe() {
  useSessionReminders(
    async () => {},
    async () => {},
    [],
  );
  return null;
}
async function mount(firedAt: number | null) {
  api.list.mockResolvedValue([
    {
      sessionId: "s1",
      dueAt: Date.now() - 1,
      firedAt,
      title: "Plan",
      harness: "codex",
      cwd: "/shop",
    },
  ]);
  await act(async () => root.render(createElement(Probe)));
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.invoke
    .mockReset()
    .mockImplementation(async (name) => (name === "notification_permission" ? "granted" : true));
  api.lead = true;
  api.locked = false;
  rememberNotificationProjects([
    { id: "local:/shop", name: "shop", detail: "", kind: "local", paths: ["/shop"] },
  ]);
  saveNotificationsEnabled(true);
  setWindowFocused(false);
  await probeNotificationPermission();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("tracks remote changes while the local revision stays still and ignores a late pre-edit read", async () => {
  vi.useFakeTimers();
  api.list.mockReset().mockResolvedValue([]);
  const dueAt = Date.now() + 600_000;
  const row = {
    project: "remote://office/work",
    session: { id: "a", title: "Office", harness: "codex" },
  };
  const earlier = { revision: 2, reminders: [{ sessionId: "a", dueAt }] };
  const old = Promise.withResolvers<typeof earlier>();
  api.remote
    .mockReset()
    .mockResolvedValueOnce({ revision: 1, reminders: [] })
    .mockResolvedValueOnce(earlier)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ revision: 3, reminders: [] })
    .mockResolvedValue({ revision: 3, reminders: [] });
  let current!: ReturnType<typeof useSessionReminders>;
  function RemoteProbe() {
    current = useSessionReminders(
      async () => {},
      async () => {},
      [row],
    );
    return null;
  }
  await act(async () => root.render(createElement(RemoteProbe)));
  await act(async () => notifyRemindersChanged());
  expect(api.remote).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(current.reminders.map((item) => item.dueAt)).toEqual([dueAt]);
  expect(api.list).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  await act(async () => current.cancel([current.reminders[0]!.sessionId], dueAt));
  await act(async () => old.resolve(earlier));
  await act(async () => current.refresh());
  expect(current.reminders).toEqual([]);
  api.clear.mockClear();
});

it("accepts a lower revision after a Host clock reset", async () => {
  api.list.mockResolvedValue([]);
  api.remote
    .mockReset()
    .mockResolvedValueOnce({
      revision: 100,
      reminders: [{ sessionId: "a", dueAt: Date.now() + 60_000 }],
    })
    .mockResolvedValueOnce({ revision: 5, reminders: [] });
  let current!: ReturnType<typeof useSessionReminders>;
  function RemoteProbe() {
    current = useSessionReminders(vi.fn(), vi.fn(), [
      { project: "remote://office/work", session: { id: "a", title: "Office", harness: "codex" } },
    ]);
    return null;
  }
  await act(async () => root.render(createElement(RemoteProbe)));
  expect(current.reminders).toHaveLength(1);
  await act(async () => current.refresh());
  expect(current.reminders).toEqual([]);
});

it.each([-1, 1])(
  "uses an observed firing once even with an hour of clock skew (%i)",
  async (direction) => {
    const dueAt = Date.now() + direction * 3_600_000;
    api.list.mockResolvedValue([]);
    api.remote
      .mockReset()
      .mockResolvedValueOnce({
        revision: 1,
        reminders: [
          { sessionId: "a", dueAt },
          { sessionId: "b", dueAt: Date.now() + 120_000 },
          { sessionId: "c", dueAt: Date.now() + 3_600_000, firedAt: Date.now() + 3_600_000 },
        ],
      })
      .mockResolvedValue({
        revision: 2,
        reminders: [
          { sessionId: "a", dueAt, firedAt: dueAt },
          { sessionId: "b", dueAt: Date.now(), firedAt: Date.now() },
        ],
      });
    let current!: ReturnType<typeof useSessionReminders>;
    function RemoteProbe() {
      current = useSessionReminders(vi.fn(), vi.fn(), [
        {
          project: "remote://office/work",
          session: { id: "a", title: "Observed", harness: "codex" },
        },
        {
          project: "remote://office/work",
          session: { id: "b", title: "Unobserved", harness: "codex" },
        },
        {
          project: "remote://office/work",
          session: { id: "c", title: "Old snapshot", harness: "codex" },
        },
      ]);
      return null;
    }
    await act(async () => root.render(createElement(RemoteProbe)));
    expect(banners()).toHaveLength(0);
    await act(async () => current.refresh());
    await act(async () => current.refresh());
    expect(current.due).toHaveLength(2);
    expect(banners().map(([, data]) => data.body)).toEqual(["Observed"]);
  },
);

it("reads once per remote Host, reopens by project without a tab, and preserves snoozes across an outage", async () => {
  const dueAt = Date.now() - 100;
  const future = Date.now() + 60_000;
  const remote = [
    { project: "remote://office/work", session: { id: "s1", title: "Office", harness: "codex" } },
    { project: "remote://office/extra", session: { id: "s2", title: "Extra", harness: "codex" } },
    { project: "remote://home/work", session: { id: "s1", title: "Home", harness: "codex" } },
  ];
  api.list.mockResolvedValue([]);
  api.remote.mockReset().mockImplementation(async (owner) => ({
    revision: 1,
    reminders:
      owner === "office"
        ? [
            { sessionId: "s1", dueAt, firedAt: dueAt },
            { sessionId: "hidden", dueAt, firedAt: dueAt },
          ]
        : [{ sessionId: "s1", dueAt: future }],
  }));
  const open = vi.fn().mockResolvedValue(undefined);
  const save = vi.fn().mockResolvedValue(undefined);
  const report = vi.spyOn(toast, "show").mockReturnValue("error");
  let current!: ReturnType<typeof useSessionReminders>;
  function RemoteProbe({ fresh }: { fresh: boolean }) {
    current = useSessionReminders(
      open,
      save,
      remote.map((row) => ({ ...row, fresh })),
    );
    return null;
  }
  await act(async () => root.render(createElement(RemoteProbe, { fresh: true })));
  expect(api.remote).toHaveBeenCalledTimes(2);
  expect(current.reminders).toHaveLength(2);
  expect(current.due.map((item) => item.title)).toEqual(["Office"]);
  const item = current.due[0]!;
  await act(async () => current.open(item));
  expect(open).toHaveBeenCalledWith("s1", "remote://office/work");
  expect(api.clear).toHaveBeenCalledExactlyOnceWith([item.sessionId], dueAt);
  await act(async () => current.schedule([item.sessionId], future));
  expect(api.set).toHaveBeenCalledExactlyOnceWith([item.sessionId], future);
  expect(save).not.toHaveBeenCalledWith([item.sessionId]);
  expect(banners()).toHaveLength(1);
  expect(banners()[0]![1]).toMatchObject({
    body: "Office",
    sessionId: `reminder:${item.sessionId}:${dueAt}`,
  });
  api.remote.mockRejectedValue(new Error("offline"));
  await act(async () => current.refresh());
  expect(current.reminders).toHaveLength(2);
  await act(async () => root.render(createElement(RemoteProbe, { fresh: false })));
  expect(current.due).toEqual([]);
  await act(async () => current.cancel([item.sessionId], dueAt));
  expect(api.clear).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ tone: "danger" }));
  expect(current.reminders).toHaveLength(2);
  await act(async () => root.render(createElement(RemoteProbe, { fresh: true })));
  expect(current.due.map((item) => item.title)).toEqual(["Office"]);
  expect(banners()).toHaveLength(1);
  api.locked = true;
  await act(async () => root.render(createElement(RemoteProbe, { fresh: true })));
  expect(current.due).toEqual([]);
});

it("reports confirmed versus failed and uncertain owners and refreshes every affected owner", async () => {
  const { ReminderEditError, remoteReminderId } =
    await import("../../sessions/model/sessionReminders");
  const dueAt = Date.now() + 60_000;
  const officeId = remoteReminderId("office", "s1");
  api.list.mockReset().mockResolvedValue([]);
  api.remote.mockReset().mockResolvedValue({ revision: 1, reminders: [] });
  const report = vi.spyOn(toast, "show").mockReturnValue("toast-id");

  let current!: ReturnType<typeof useSessionReminders>;
  function MixedProbe() {
    current = useSessionReminders(vi.fn(), vi.fn(), [
      {
        project: "remote://office/work",
        session: { id: "s1", title: "Office", harness: "codex" },
        fresh: true,
      },
      {
        project: "remote://studio/work",
        session: { id: "s2", title: "Studio", harness: "codex" },
        fresh: true,
      },
    ]);
    return null;
  }
  await act(async () => root.render(createElement(MixedProbe)));
  api.list.mockClear();
  api.remote.mockClear();

  api.set.mockRejectedValueOnce(
    new ReminderEditError("Partial failure", [
      { owner: undefined, sessionIds: ["local-1"], status: "confirmed" },
      {
        owner: "office",
        sessionIds: ["s1"],
        status: "failed",
        error: new Error("Host rejected request: busy"),
      },
    ]),
  );
  await act(async () => current.schedule(["local-1", officeId], dueAt));
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tone: "warning",
      message: expect.stringContaining("Updated reminders on This computer, but failed on office."),
    }),
  );
  // Both local and remote owners refreshed despite partial failure.
  expect(api.list).toHaveBeenCalledTimes(1);
  expect(api.remote).toHaveBeenCalledWith("office");

  api.list.mockClear();
  api.remote.mockClear();
  api.clear.mockRejectedValueOnce(
    new ReminderEditError("Uncertain reply", [
      { owner: undefined, sessionIds: ["local-1"], status: "confirmed" },
      {
        owner: "office",
        sessionIds: ["s1"],
        status: "uncertain",
        error: new Error("RPC_WS_INTERRUPTED"),
      },
    ]),
  );
  await act(async () => current.cancel(["local-1", officeId], dueAt));
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tone: "warning",
      message: expect.stringContaining(
        "Updated reminders on This computer, but could not confirm office.",
      ),
    }),
  );
  expect(api.list).toHaveBeenCalledTimes(1);
  expect(api.remote).toHaveBeenCalledWith("office");

  // Mixed failed and uncertain owners with no confirmed owner must name both groups.
  const studioId = remoteReminderId("studio", "s2");
  api.set.mockRejectedValueOnce(
    new ReminderEditError("Mixed failure", [
      {
        owner: "office",
        ownerLabel: "Office Mac",
        sessionIds: ["s1"],
        status: "failed",
        error: new Error("Host rejected request: busy"),
      },
      {
        owner: "studio",
        ownerLabel: "Studio PC",
        sessionIds: ["s2"],
        status: "uncertain",
        error: new Error("RPC_WS_INTERRUPTED"),
      },
    ]),
  );
  await act(async () => current.schedule([officeId, studioId], dueAt));
  expect(report).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tone: "danger",
      message: expect.stringContaining(
        "Could not update reminders on Office Mac, and could not confirm Studio PC.",
      ),
    }),
  );
});

it("shows one banner for a reminder the Host just fired, addressed to its conversation", async () => {
  await mount(Date.now());
  expect(banners()).toHaveLength(1);
  expect(banners()[0]![1]).toMatchObject({
    sessionId: expect.stringMatching(/^reminder:s1:\d+$/),
    body: "Plan",
  });
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(Probe)));
  expect(banners()).toHaveLength(1);
});

it("hides the conversation title of a locked project", async () => {
  api.locked = true;
  await mount(Date.now());
  expect(banners()).toHaveLength(1);
  expect(JSON.stringify(banners())).not.toContain("Plan");
});

it.each([
  ["a reminder that fired long ago", () => Date.now() - 10 * 60_000],
  ["a reminder the Host has not fired", () => null],
])("shows no banner for %s", async (_name, firedAt) => {
  await mount(firedAt());
  expect(banners()).toEqual([]);
});

it("leaves the banner to the lead window", async () => {
  api.lead = false;
  await mount(Date.now());
  expect(banners()).toEqual([]);
});

it("shows no banner while the owner is in the app", async () => {
  setWindowFocused(true);
  await mount(Date.now());
  expect(banners()).toEqual([]);
});
