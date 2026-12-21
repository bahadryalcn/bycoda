// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  AssistantJob,
  AssistantSnapshot,
} from "../../../shared/model/host-contracts/assistant";
import type { ManualSupervisionController } from "../model/assistantManual";

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("../model/assistantSessions", () => ({ useAssistantSession: mocks.session }));
vi.mock("../../sessions/public/modelSource", () => ({
  useModelSource: () => ({
    resolve: (harness: string, model: string) => ({
      harness,
      id: model,
      name: model === "gpt-fixture" ? "GPT Fixture" : model,
    }),
  }),
}));
vi.mock("../../../shared/i18n", () => ({
  t: (key: string) => key,
  useT: () => (key: string) => key,
  useLocale: () => "en",
  formatNumber: (value: number) => String(value),
}));
import { AssistantSessions } from "./AssistantSessions";
import { ManualSessionSupervision } from "./ManualSessionSupervision";
import { AssistantRoomContext, type AssistantRoom } from "./room/assistantRoomContext";
import { SessionsTab } from "./room/SessionsTab";

let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
const job = {
  id: "job-one",
  title: "Check recovery",
  projectId: "project-one",
  status: "running",
  sessionIds: ["session-one"],
} as AssistantJob;
const button = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent === name || element.getAttribute("aria-label") === name,
  )!;
async function render(props: Partial<Parameters<typeof AssistantSessions>[0]> = {}) {
  await act(() =>
    root.render(
      createElement(AssistantSessions, {
        jobs: [],
        query: "",
        filter: "",
        projectName: (id) => id,
        ...props,
      }),
    ),
  );
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.session.mockReturnValue({
    record: {
      projectId: "project-one",
      environmentId: "original-host",
      status: "idle",
      updatedAt: 1,
      session: { title: "Recovery session" },
    },
    loading: false,
    error: "",
    refresh: vi.fn(),
  });
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("offers the jobs destination when no job sessions exist", async () => {
  const onJobs = vi.fn();
  await render({ onJobs });
  expect(container.textContent).toContain("No sessions from assistant jobs yet");
  expect(button("Clear filters")).toBeUndefined();
  await act(() => button("View jobs").click());
  expect(onJobs).toHaveBeenCalledOnce();
});

it.each([
  { query: "no match", filter: "" },
  { query: "", filter: "completed" },
])("distinguishes filtered results from an unused job list: %j", async (criteria) => {
  const onReset = vi.fn();
  await render({ jobs: [job], ...criteria, onReset, onJobs: vi.fn() });
  expect(container.textContent).toContain("No matching sessions");
  expect(container.textContent).not.toContain("No sessions from assistant jobs yet");
  expect(button("View jobs")).toBeUndefined();
  await act(() => button("Clear filters").click());
  expect(onReset).toHaveBeenCalledOnce();
});

it("names the provider and model beside each job session title", async () => {
  mocks.session.mockReturnValue({
    record: {
      projectId: "project-one",
      environmentId: "original-host",
      status: "running",
      updatedAt: 1,
      session: { title: "Recovery session", harness: "codex", model: "gpt-fixture" },
    },
    loading: false,
    error: "",
    refresh: vi.fn(),
  });
  await render({ jobs: [job] });
  const model = container.querySelector("[data-session-model]");
  expect(model?.textContent).toBe("GPT Fixture");
  expect(model?.querySelector("img")).toBeTruthy();
  const row = container.querySelector('[data-assistant-session="session-one"]');
  expect(row?.textContent).toContain("Recovery session");
});

it("omits the model label while the session record has no provider", async () => {
  await render({ jobs: [job] });
  expect(container.querySelector("[data-session-model]")).toBeNull();
  expect(container.textContent).toContain("Recovery session");
});

it("shows unknown context usage as an empty meter and text, never as ready", async () => {
  await render({ jobs: [job] });
  expect(container.textContent).toContain("Context usage unavailable");
  expect(container.textContent).not.toContain("Context ready");
  expect(container.querySelector('[role="meter"]')).toBeNull();
});

it.each([
  { used: 10, tone: "neutral", reason: "Context ready" },
  { used: 60, tone: "warning", reason: "Compaction required before the next message" },
  { used: 90, tone: "danger", reason: "Handoff required before the next message" },
])("tones the context meter by threshold: $used of 100", async ({ used, tone, reason }) => {
  mocks.session.mockReturnValue({
    record: {
      projectId: "project-one",
      environmentId: "original-host",
      status: "running",
      updatedAt: 1,
      session: { title: "Recovery session", context: { used, window: 100 } },
    },
    loading: false,
    error: "",
    refresh: vi.fn(),
  });
  await render({ jobs: [job] });
  const meter = container.querySelector('[role="meter"]');
  expect(meter?.getAttribute("aria-valuenow")).toBe(String(used));
  expect(meter?.getAttribute("data-tone")).toBe(tone);
  expect(container.textContent).toContain(reason);
});

it("opens the session on the Host confirmed by its record", async () => {
  const onOpenSession = vi.fn();
  await render({ jobs: [job], environmentId: "requested-host", onOpenSession });
  expect(container.textContent).toContain("Recovery session");
  await act(() => button("Open session").click());
  expect(onOpenSession).toHaveBeenCalledWith("session-one", "original-host");
});

it("groups sessions under their job and keeps a skeleton while the first record loads", async () => {
  mocks.session.mockReturnValue({
    record: null,
    loading: true,
    error: "",
    refresh: vi.fn(),
  });
  await render({ jobs: [job, { ...job, id: "job-two", title: "Second job", sessionIds: ["s2"] }] });
  const groups = [...container.querySelectorAll("[data-assistant-session-group]")];
  expect(groups.map((group) => group.getAttribute("data-assistant-session-group"))).toEqual([
    "job-one",
    "job-two",
  ]);
  expect(groups[0].textContent).toContain("Check recovery");
  const row = container.querySelector('[data-assistant-session="session-one"]');
  await vi.waitFor(() =>
    expect(row?.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThan(0),
  );
  expect(row?.textContent).not.toContain("Context usage unavailable");
});

it("keeps unavailable manual policy unknown and offers refresh recovery", async () => {
  const refresh = vi.fn(async (): Promise<true | undefined> => undefined);
  const controller: ManualSupervisionController = {
    data: null,
    pending: "",
    stopping: false,
    problem: null,
    chief: true,
    refresh,
    enroll: vi.fn(),
    revoke: vi.fn(),
    save: vi.fn(),
    off: vi.fn(),
  };
  await act(() =>
    root.render(
      createElement(ManualSessionSupervision, {
        controller,
        projects: [],
      }),
    ),
  );
  expect(container.textContent).toContain("Unknown");
  expect(container.textContent).toContain(
    "Manual supervision state is unavailable. Refresh to retry.",
  );
  expect(
    [...container.querySelectorAll("span")].some((element) => element.textContent === "Off"),
  ).toBe(false);
  await act(() => button("Refresh").click());
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps disabled supervision compact during a background refresh", async () => {
  const controller: ManualSupervisionController = {
    data: { policy: { enabled: false, version: 1, projectIds: [] }, grants: [], candidates: [] },
    pending: "list",
    stopping: false,
    problem: null,
    chief: true,
    refresh: vi.fn(),
    enroll: vi.fn(),
    revoke: vi.fn(),
    save: vi.fn(),
    off: vi.fn(),
  };
  await act(() =>
    root.render(createElement(ManualSessionSupervision, { controller, projects: [] })),
  );
  expect(container.textContent).toContain("Off");
  expect(container.textContent).not.toContain("Turn off supervision");
  expect(container.textContent).not.toContain("No visible conversations");
});

it("matches planning, running and stalled jobs under the working session filter", async () => {
  await render({
    filter: "working",
    jobs: [
      { ...job, id: "j-run", title: "Running job", status: "running", sessionIds: ["s-run"] },
      { ...job, id: "j-plan", title: "Planning job", status: "planning", sessionIds: ["s-plan"] },
      { ...job, id: "j-stall", title: "Stalled job", status: "stalled", sessionIds: ["s-stall"] },
      { ...job, id: "j-wait", title: "Waiting job", status: "waiting", sessionIds: ["s-wait"] },
      { ...job, id: "j-done", title: "Done job", status: "done", sessionIds: ["s-done"] },
    ],
  });
  const groups = [...container.querySelectorAll("[data-assistant-session-group]")].map((node) =>
    node.getAttribute("data-assistant-session-group"),
  );
  expect(groups).toEqual(["j-run", "j-plan", "j-stall"]);
});

it("renders the 4-tile session overview and syncs tiles and quick filter control", async () => {
  const controller: ManualSupervisionController = {
    data: {
      policy: { enabled: true, version: 1, projectIds: ["project-one"] },
      grants: [
        {
          id: "g-visible",
          version: 1,
          active: true,
          sessionId: "manual-1",
          title: "Visible manual",
          source: { projectId: "project-one" },
        },
        {
          id: "g-hidden",
          version: 1,
          active: true,
          sessionId: "manual-hidden",
          title: "Hidden project manual",
          source: { projectId: "project-locked" },
        },
        {
          id: "g-inactive",
          version: 1,
          active: false,
          sessionId: "manual-off",
          title: "Revoked manual",
          source: { projectId: "project-one" },
        },
      ] as unknown as NonNullable<ManualSupervisionController["data"]>["grants"],
      candidates: [],
    },
    pending: "",
    stopping: false,
    problem: null,
    chief: true,
    refresh: vi.fn(),
    enroll: vi.fn(),
    revoke: vi.fn(),
    save: vi.fn(),
    off: vi.fn(),
  };
  const snapshot = {
    profile: {},
    jobs: [
      { ...job, id: "j-run", title: "Run", status: "running", sessionIds: ["s-1", "s-2"] },
      { ...job, id: "j-wait", title: "Wait", status: "waiting", sessionIds: ["s-3"] },
      { ...job, id: "j-done", title: "Done", status: "done", sessionIds: ["s-4"] },
    ],
  } as unknown as AssistantSnapshot;

  function Harness() {
    const [filter, setFilter] = useState("");
    const [query, setQuery] = useState("");
    const room = {
      environmentId: "env-1",
      projects: [{ id: "project-one", name: "One", path: "/one" }],
      view: "Sessions",
      setSettings: vi.fn(),
      query,
      setQuery,
      filter,
      setFilter,
      manual: controller,
      onOpenSession: vi.fn(),
      props: {},
      projectName: (id: string) => id,
    } as unknown as AssistantRoom;
    return createElement(
      AssistantRoomContext.Provider,
      { value: room },
      createElement(SessionsTab, { snapshot }),
    );
  }

  await act(() => root.render(createElement(Harness)));
  const summary = container.querySelector('[role="group"][aria-label="Session overview"]');
  expect(summary).toBeTruthy();
  expect(summary?.textContent).toContain("Working2");
  expect(summary?.textContent).toContain("Waiting1");
  expect(summary?.textContent).toContain("Supervised1");
  expect(summary?.textContent).toContain("Total sessions4");

  const tile = (name: string) =>
    [...summary!.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
      node.textContent?.startsWith(name),
    )!;
  await act(() => tile("Working").click());
  expect(container.querySelectorAll("[data-assistant-session]")).toHaveLength(2);
  // Clicking the active tile again clears the filter back to all sessions.
  await act(() => tile("Working").click());
  expect(container.querySelectorAll("[data-assistant-session]")).toHaveLength(4);

  await act(() => tile("Waiting").click());
  expect(container.querySelectorAll("[data-assistant-session]")).toHaveLength(1);
  await act(() => tile("Total sessions").click());
  expect(container.querySelectorAll("[data-assistant-session]")).toHaveLength(4);

  const quickFilter = container.querySelector('[role="radiogroup"][aria-label="Filter sessions"]');
  expect(quickFilter).toBeTruthy();
  const segment = (name: string) =>
    [...quickFilter!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (node) => node.textContent === name,
    )!;
  await act(() => segment("Done").click());
  expect(container.querySelectorAll("[data-assistant-session]")).toHaveLength(1);
  expect(container.querySelector('[data-assistant-session="s-4"]')).toBeTruthy();
  await act(() => segment("All").click());
  expect(container.querySelectorAll("[data-assistant-session]")).toHaveLength(4);
});

it("hides the inline quick filter when no job sessions exist", async () => {
  const controller: ManualSupervisionController = {
    data: { policy: { enabled: false, version: 1, projectIds: [] }, grants: [], candidates: [] },
    pending: "",
    stopping: false,
    problem: null,
    chief: true,
    refresh: vi.fn(),
    enroll: vi.fn(),
    revoke: vi.fn(),
    save: vi.fn(),
    off: vi.fn(),
  };
  const room = {
    environmentId: "env-1",
    projects: [],
    view: "Sessions",
    setSettings: vi.fn(),
    query: "",
    setQuery: vi.fn(),
    filter: "",
    setFilter: vi.fn(),
    manual: controller,
    onOpenSession: vi.fn(),
    props: {},
    projectName: (id: string) => id,
  } as unknown as AssistantRoom;
  await act(() =>
    root.render(
      createElement(
        AssistantRoomContext.Provider,
        { value: room },
        createElement(SessionsTab, {
          snapshot: { profile: {}, jobs: [] } as unknown as AssistantSnapshot,
        }),
      ),
    ),
  );
  expect(container.querySelector('[role="radiogroup"][aria-label="Filter sessions"]')).toBeNull();
});
