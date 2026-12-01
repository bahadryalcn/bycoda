// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useNewSessionActions,
  type NewSessionActionDeps,
  type NewSessionActions,
} from "./useNewSessionActions";
import { useAddNoteToChatListener } from "../control/useWorkspaceWindowEvents";
import { requestAddNoteToChat, type Note } from "../../../features/notes";
import type { InboxItem } from "../../../features/inbox/model/githubTasks";
import { getComposerAttachments } from "../../../features/sessions/public/draftCache";
import {
  getSessions,
  resetSessionsStore,
  setSessions,
} from "../../../features/sessions/model/sessionsStore";

const { request, toast, describeItem } = vi.hoisted(() => ({
  request: vi.fn(),
  toast: vi.fn(),
  describeItem: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => "/saved/image.png" }));
vi.mock("../../../features/connections/public/localHost", () => ({ localHostRequest: request }));
vi.mock("../../../shared/ui/ToastRegion", () => ({ toast: { show: toast } }));
vi.mock("../../../features/inbox/model/inboxContext", () => ({
  inboxTrackerDescription: describeItem,
}));

const note: Note = {
  id: "note",
  slug: "note",
  title: "Note",
  body: "Exact **Markdown**.",
  tags: [],
  sourceCwd: "/work/source",
  createdAt: 1,
  updatedAt: 1,
};
let actions: NewSessionActions;
let cleanup: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  resetSessionsStore([]);
  const tabsRef: NewSessionActionDeps["tabsRef"] = { current: [] };
  const sessionsRef = { current: getSessions() };
  const deps: NewSessionActionDeps = {
    active: undefined,
    sessionDefaults: undefined,
    projectCwd: "/current",
    sidebarCwd: "/current",
    tabsRef,
    sessionsRef,
    setSessions: (update) => {
      setSessions(update);
      sessionsRef.current = getSessions();
    },
    setTabs: (update) => {
      tabsRef.current = typeof update === "function" ? update(tabsRef.current) : update;
    },
    setSearchViewOpen: vi.fn(),
    setInboxViewOpen: vi.fn(),
    setNotesViewOpen: vi.fn(),
    setAutomationsViewOpen: vi.fn(),
    setSidebarTab: vi.fn(),
    setActiveTabId: vi.fn(),
    setComposerFocused: vi.fn(),
    workspaceNavigation: { cancel: vi.fn() },
    activateTab: vi.fn(),
    appendTab: (tab) => deps.setTabs((tabs) => [...tabs, tab]),
    followProject: vi.fn(),
  };
  function Harness() {
    actions = useNewSessionActions(deps);
    useAddNoteToChatListener(actions.onAddNoteToChat);
    return null;
  }
  act(() => root.render(createElement(Harness)));
  cleanup = () => {
    act(() => root.unmount());
    resetSessionsStore([]);
    container.remove();
    vi.unstubAllGlobals();
  };
});
afterEach(() => cleanup());

it("opens the chosen project with exact note context and retains the source for later quick actions", () => {
  act(() => requestAddNoteToChat(note, "/work/target"));
  expect(getSessions()).toHaveLength(1);
  expect(getSessions()[0]).toMatchObject({
    cwd: "/work/target",
    noteCard: { sourceCwd: "/work/source", body: note.body },
  });
  expect(getSessions()[0].noteCard).not.toHaveProperty("targetCwd");
  expect(getSessions()[0].blocks).toHaveLength(0);
  expect(getSessions()[0].busy).not.toBe(true);
  act(() => requestAddNoteToChat(note));
  expect(getSessions()[1]).toMatchObject({ cwd: "/work/source" });
  expect(note.sourceCwd).toBe("/work/source");
});

it("attaches the note's images before the chat opens and names a lost one", async () => {
  request.mockImplementation(async (_method: string, { asset }: { asset: string }) => {
    if (asset.endsWith("lost.png")) throw new Error("Note image was not found");
    return { mimeType: "image/png", dataBase64: btoa("image") };
  });
  const body = "![a](/note-assets/note/cart.png) ![b](/note-assets/note/lost.png)";
  act(() => requestAddNoteToChat({ ...note, body }));
  expect(getSessions()).toHaveLength(0);
  await act(() => vi.waitFor(() => expect(getSessions()).toHaveLength(1)));
  const [session] = getSessions();
  expect(session.noteCard?.body).toBe(body);
  expect(getComposerAttachments(session.id)).toMatchObject([{ name: "cart.png" }]);
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining("lost.png") }),
  );
});

it("starts one chat for an inbox item and starts again after a failure", async () => {
  const item = {
    provider: "jira",
    kind: "jira",
    id: "shop-9",
    identifier: "SHOP-9",
    number: 9,
    title: "Add filters",
    url: "https://shop.example.com/browse/SHOP-9",
    repo: "",
    labels: [],
    projectPath: "/shop",
  } as unknown as InboxItem;
  describeItem.mockRejectedValueOnce(new Error("Jira is not connected"));
  await expect(actions.onStartInboxItem(item)).rejects.toThrow("Jira is not connected");
  expect(getSessions()).toHaveLength(0);

  describeItem.mockResolvedValue("Filter by size");
  await act(async () => {
    await Promise.all([actions.onStartInboxItem(item), actions.onStartInboxItem(item)]);
  });
  expect(getSessions()).toHaveLength(1);
  expect(getSessions()[0]).toMatchObject({
    cwd: "/shop",
    inboxCard: { identifier: "SHOP-9", prompt: expect.stringContaining("Filter by size") },
  });
});
