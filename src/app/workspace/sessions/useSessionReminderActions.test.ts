// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  useSessionReminderActions,
  type SessionReminderActionsDeps,
} from "./useSessionReminderActions";
import { remoteSessionOwnershipKey } from "../../model/sessionWindowOwnership";
import { rememberRemoteSession } from "../../../features/connections/model/connections";
import { toast } from "../../../shared/ui/ToastRegion";

const api = vi.hoisted(() => ({ route: vi.fn(), clear: vi.fn() }));
vi.mock("../../model/windowNavigation", () => ({ routeWindowDestination: api.route }));
vi.mock("../../../features/sessions/model/sessionReminders", async (original) => ({
  ...(await original<typeof import("../../../features/sessions/model/sessionReminders")>()),
  listReminders: async () => [],
  listRemoteReminders: async () => ({ revision: 1, reminders: [] }),
  clearReminders: api.clear,
}));

const project = "remote://office/work";
const click = { sessionId: "@office:saved", dueAt: 123 };
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  rememberRemoteSession("peer-tab");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  roots.push(root);
  const report = vi.spyOn(toast, "show").mockReturnValue("error");
  const select = vi.fn().mockResolvedValue(true);
  const open = vi.fn().mockResolvedValue(true);
  const settings = vi.fn();
  const picker = vi.fn();
  const deps: SessionReminderActionsDeps = {
    listedRemoteSessions: [
      { project, fresh: true, session: { id: "saved", title: "Work", harness: "codex" } },
    ],
    liveAgents: [],
    onSelectRemoteSession: select,
    openSession: open,
    ensureOpenSession: vi.fn(),
    setSearchViewOpen: vi.fn(),
    setInboxViewOpen: vi.fn(),
    setNotesViewOpen: vi.fn(),
    setAutomationsViewOpen: vi.fn(),
    setSettingsOpen: settings,
    setFilePickerOpen: picker,
    setSidebarTab: vi.fn(),
    setProjectCwd: vi.fn(),
    setRecents: vi.fn(),
  };
  let current!: ReturnType<typeof useSessionReminderActions>;
  function Probe() {
    current = useSessionReminderActions(deps);
    return null;
  }
  const render = () => act(async () => root.render(createElement(Probe)));
  await render();
  return {
    deps,
    render,
    select,
    open,
    settings,
    picker,
    report,
    click: () => act(async () => current.sessionReminders.open(click)),
  };
}

it("closes Settings and the file picker only after successfully opening the remote chat", async () => {
  api.route.mockResolvedValue(false);
  const view = await mount();
  view.select.mockResolvedValueOnce(false);
  await view.click();
  expect(view.settings).not.toHaveBeenCalled();
  expect(view.picker).not.toHaveBeenCalled();
  expect(api.clear).not.toHaveBeenCalled();
  await view.click();
  expect(view.select).toHaveBeenCalledWith(project, "saved");
  expect(view.settings).toHaveBeenCalledExactlyOnceWith(false);
  expect(view.picker).toHaveBeenCalledExactlyOnceWith(false);
  expect(api.clear).toHaveBeenCalledExactlyOnceWith([click.sessionId], click.dueAt);
});

it("focuses the matching live tab in another window and clears only after focus succeeds", async () => {
  api.route.mockResolvedValue(false);
  const view = await mount();
  rememberRemoteSession("peer-tab", "saved");
  view.deps.liveAgents = [
    { id: "saved", cwd: "remote://other/work", ownerWindowLabel: "other" },
    { id: "peer-tab", cwd: project, ownerWindowLabel: "peer" },
  ];
  await view.render();
  view.open.mockResolvedValueOnce(false);
  await view.click();
  expect(api.clear).not.toHaveBeenCalled();
  await view.click();
  expect(view.open).toHaveBeenCalledWith("peer-tab");
  expect(view.select).not.toHaveBeenCalled();
  expect(api.clear).toHaveBeenCalledExactlyOnceWith([click.sessionId], click.dueAt);
});

it("acknowledges an idle remote tab already focused in its owning window", async () => {
  api.route.mockResolvedValue(true);
  const view = await mount();
  view.select.mockResolvedValue(false);
  await view.click();
  expect(api.route).toHaveBeenCalledWith({
    kind: "session",
    sessionId: remoteSessionOwnershipKey(project, "saved"),
    requireOwned: true,
  });
  expect(view.select).not.toHaveBeenCalled();
  expect(view.report).not.toHaveBeenCalled();
  expect(api.clear).toHaveBeenCalledExactlyOnceWith([click.sessionId], click.dueAt);
});
