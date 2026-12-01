// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ list: vi.fn(), invoke: vi.fn(), lead: true, locked: false }));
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
}));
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
});

it("shows one banner for a reminder the Host just fired, addressed to its conversation", async () => {
  await mount(Date.now());
  expect(banners()).toHaveLength(1);
  expect(banners()[0]![1]).toMatchObject({
    sessionId: expect.stringMatching(/^reminder:s1:\d+$/),
    body: "Plan",
  });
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
