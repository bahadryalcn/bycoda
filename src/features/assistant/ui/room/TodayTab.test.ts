// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AssistantRequestSchema,
  type AssistantSnapshot,
} from "../../../../shared/model/host-contracts/assistant";

const mock = vi.hoisted(() => ({
  environmentId: "room-fixture" as string | null,
  automations: [] as unknown[],
  snapshot: null as AssistantSnapshot | null,
  request: vi.fn(),
  refresh: vi.fn(async () => {}),
  board: vi.fn(),
}));

vi.mock("../../../tasks/public/workBoard", () => ({ openWorkBoardAt: mock.board }));
vi.mock("../../model/assistantClient", () => ({
  useAssistantSnapshot: () => ({
    snapshot: mock.snapshot,
    environmentId: mock.environmentId,
    loading: false,
    error: "",
    refresh: mock.refresh,
  }),
  assistantIdentity: (profile: {
    name?: string;
    setupComplete?: boolean;
    voiceSetupComplete?: boolean;
  }) => ({
    name: profile?.name ?? "",
    title: profile?.name ?? "Set up",
    room: `Room for ${profile?.name ?? ""}`,
    setupComplete: profile?.setupComplete,
    voiceSetupComplete: profile?.voiceSetupComplete,
  }),
  assistantRequest: mock.request,
  operationId: () => crypto.randomUUID(),
}));
vi.mock("../../model/assistantHostRead", () => ({
  captureAssistantHostRead: async (environmentId?: string) => ({
    environmentId: environmentId ?? "room-fixture",
    automations: async () => mock.automations,
    projects: async () => (await mock.request({ op: "projects.list" })).projects,
    snapshot: async () => (await mock.request({ op: "snapshot", limit: 100 })).snapshot,
    session: async (id: string) => ({
      session: { id, title: id, blocks: [] },
      projectId:
        mock.snapshot?.jobs.find((entry) => entry.sessionIds.includes(id))?.projectId ??
        "project-one",
      status: "running",
      updatedAt: 1,
    }),
  }),
}));
vi.mock("../../../voice/ui/VoiceSetupSteps", () => ({
  VoiceSetupSteps: () => null,
}));
vi.mock("../../../sessions/ui/ModelPicker", () => ({
  ModelPicker: () => null,
}));
vi.mock("../../../../shared/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../shared/i18n")>()),
  dateTimeFormat: (locale: string, options?: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, options),
  formatNumber: (value: number) => value.toLocaleString("en-US"),
  formatDate: (value: number | Date, options?: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", options).format(value),
  t: (key: string, params?: Record<string, string | number>) =>
    key.replace(/\{(p\d+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`)),
  useT: () => (key: string, params?: Record<string, string | number>) =>
    key.replace(/\{(p\d+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`)),
  useLocale: () => "en",
  useLocaleDirection: () => "ltr",
  translateAt: (_locale: string, key: string) => key,
}));

import { AssistantView } from "../AssistantView";
import { job, snapshot, stubNavigatorLocks } from "../AssistantView.testSupport";

let root: Root | undefined;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  stubNavigatorLocks();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mock.environmentId = "room-fixture";
  mock.automations = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  mock.snapshot = snapshot();
  mock.request.mockImplementation(async (input) => {
    AssistantRequestSchema.parse(input);
    if (input.op === "projects.list")
      return { projects: [{ id: "project-one", path: "/one", name: "One" }] };
    if (input.op === "threads.messages") return { messages: [] };
    if (input.op === "snapshot") return { snapshot: mock.snapshot };
    return { ok: true };
  });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  localStorage.clear();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "locks");
});

async function render(props: Parameters<typeof AssistantView>[0] = {}) {
  if (!root) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(AssistantView, {
          projectPath: "/one",
          projects: [{ id: "project-one", name: "One", path: "/one" }],
          ...props,
        }),
      ),
    ),
  );
}

function kpiTile(label: string) {
  const group = container.querySelector('[role="group"][aria-label="Today at a glance"]')!;
  expect(group).not.toBeNull();
  const button = [...group.querySelectorAll<HTMLButtonElement>("button")].find((element) =>
    element.textContent?.includes(label),
  );
  expect(button, `KPI tile "${label}"`).toBeDefined();
  return button!;
}

function jobsSection() {
  const heading = [...container.querySelectorAll("h2")].find(
    (node) => node.textContent?.trim() === "Active jobs",
  );
  expect(heading).toBeDefined();
  return heading!.closest("section")!;
}

it("renders the top 4 KPI tiles, filters JobsTab inline on click, and navigates Updates today to History", async () => {
  const now = Date.now();
  mock.snapshot!.jobs = [
    {
      ...job("job-waiting"),
      title: "Waiting job",
      status: "waiting",
      sessionIds: ["sess-waiting"],
      updatedAt: now,
    },
    {
      ...job("job-running"),
      title: "Running job",
      status: "running",
      sessionIds: ["sess-running"],
      updatedAt: now,
    },
    {
      ...job("job-done"),
      title: "Finished job",
      status: "done",
      sessionIds: ["sess-done"],
      updatedAt: now,
    },
  ];
  mock.snapshot!.ownerQuestions = [
    {
      id: "q-1",
      version: 1,
      status: "open",
      origin: "chief",
      jobId: "job-waiting",
      projectIds: ["project-one"],
      sourceToken: "a".repeat(64),
      createdAt: now,
      updatedAt: now,
      prompt: {
        requestId: 1,
        occurrenceId: "prompt-1",
        behavior: "nonBlocking",
        title: "Need direction",
        questions: [
          {
            id: "item-1",
            prompt: "Pick one",
            multiSelect: false,
            allowCustom: false,
            options: [{ id: "a", label: "Option A" }],
          },
        ],
      },
    },
  ];
  mock.snapshot!.activity = [
    {
      id: "act-1",
      version: 1,
      kind: "job.started",
      summary: "Started running job",
      jobId: "job-running",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "act-2",
      version: 1,
      kind: "job.done",
      summary: "Finished job",
      jobId: "job-done",
      createdAt: now,
      updatedAt: now,
    },
  ];
  mock.snapshot!.usage.total = 4200;

  await render();

  const waitingTile = kpiTile("Waiting for you");
  const workingTile = kpiTile("Working");
  const doneTile = kpiTile("Done today");
  const updatesTile = kpiTile("Updates today");

  // Waiting includes 1 waiting job + 1 visible open owner question = 2
  expect(waitingTile.textContent).toContain("2");
  expect(workingTile.textContent).toContain("1");
  expect(doneTile.textContent).toContain("1");
  expect(updatesTile.textContent).toContain("2");
  expect(updatesTile.textContent).toContain("4,200 tokens today");

  // Clicking Waiting for you filters JobsTab inline and toggles aria-pressed
  await act(async () => waitingTile.click());
  expect(waitingTile.getAttribute("aria-pressed")).toBe("true");
  expect(jobsSection().textContent).toContain("Waiting job");
  expect(jobsSection().textContent).not.toContain("Running job");

  // Clicking Waiting for you again toggles back to All
  await act(async () => waitingTile.click());
  expect(waitingTile.getAttribute("aria-pressed")).toBe("false");
  expect(jobsSection().textContent).toContain("Waiting job");
  expect(jobsSection().textContent).toContain("Running job");

  // Clicking Working filters to working jobs
  await act(async () => workingTile.click());
  expect(workingTile.getAttribute("aria-pressed")).toBe("true");
  expect(jobsSection().textContent).toContain("Running job");
  expect(jobsSection().textContent).not.toContain("Waiting job");

  // Clicking Done today shows today's done jobs inline
  await act(async () => doneTile.click());
  expect(doneTile.getAttribute("aria-pressed")).toBe("true");
  expect(jobsSection().textContent).toContain("Finished job");
  expect(jobsSection().textContent).not.toContain("Running job");

  // Clicking Updates today navigates to History
  await act(async () => updatesTile.click());
  expect(container.querySelector("#assistant-content")?.getAttribute("data-view")).toBe("History");
});

it("expands JobsTab beyond 3 jobs with Show more and collapses back with Show less", async () => {
  mock.snapshot!.jobs = ["a", "b", "c", "d", "e"].map((id) => ({
    ...job(`job-${id}`),
    title: `Job ${id}`,
    sessionIds: [`sess-${id}`],
  }));

  await render();

  const section = jobsSection();
  expect(section.textContent).toContain("Job a");
  expect(section.textContent).toContain("Job c");
  expect(section.textContent).not.toContain("Job d");
  expect(section.textContent).not.toContain("Job e");

  const showMore = [...section.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Show more (2)",
  )!;
  expect(showMore).toBeDefined();
  await act(async () => showMore.click());

  expect(section.textContent).toContain("Job d");
  expect(section.textContent).toContain("Job e");

  const showLess = [...section.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Show less",
  )!;
  expect(showLess).toBeDefined();
  await act(async () => showLess.click());

  expect(section.textContent).not.toContain("Job d");
});

it("renders TodaySessionsCard active sessions, opens a session, and navigates to All sessions", async () => {
  const openSession = vi.fn(async () => {});
  mock.snapshot!.jobs = [
    {
      ...job("j1"),
      title: "Refactor auth",
      status: "running",
      sessionIds: ["s1"],
    },
    {
      ...job("j2"),
      title: "Review PR",
      status: "waiting",
      sessionIds: ["s2"],
    },
    {
      ...job("j3"),
      title: "Completed job",
      status: "done",
      sessionIds: ["s3"],
    },
    {
      ...job("j4"),
      title: "Queued without session",
      status: "queued",
      sessionIds: [],
    },
  ];

  await render({ onOpenSession: openSession });

  const card = container.querySelector('section[aria-label="Active sessions"]')!;
  expect(card).not.toBeNull();
  expect(card.textContent).toContain("Refactor auth");
  expect(card.textContent).toContain("Review PR");
  expect(card.textContent).not.toContain("Completed job");
  expect(card.textContent).not.toContain("Queued without session");

  const openButtons = [...card.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent?.trim() === "Open",
  );
  expect(openButtons).toHaveLength(2);
  await act(async () => openButtons[0]!.click());
  expect(openSession).toHaveBeenCalledWith("s1", "room-fixture");

  const allSessions = [...card.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "All sessions",
  )!;
  expect(allSessions).toBeDefined();
  await act(async () => allSessions.click());
  expect(container.querySelector("#assistant-content")?.getAttribute("data-view")).toBe("Sessions");
});

it("syncs the inline JobsTab SegmentedControl with top KPI tiles and renders the 7-day LineChart", async () => {
  const now = Date.now();
  mock.snapshot!.jobs = [
    {
      ...job("job-waiting"),
      title: "Waiting task",
      status: "waiting",
      sessionIds: [],
      updatedAt: now,
    },
    {
      ...job("job-running"),
      title: "Running task",
      status: "running",
      sessionIds: [],
      updatedAt: now,
    },
  ];
  mock.snapshot!.activity = [
    {
      id: "act-line",
      version: 1,
      kind: "job.started",
      summary: "Started running task",
      jobId: "job-running",
      createdAt: now,
      updatedAt: now,
    },
  ];

  await render();

  // Jobs exist with no active sessions: quiet single-line hint appears
  const sessionsCard = container.querySelector('section[aria-label="Active sessions"]')!;
  expect(sessionsCard.textContent).toContain("No active sessions");

  // 7-day LineChart ("Updates per day") and DonutChart ("Jobs by status") render in the Charts section
  expect(container.querySelector('[aria-label="Updates per day"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Jobs by status"]')).not.toBeNull();

  // Inline SegmentedControl inside JobsTab filters jobs and syncs KPI tile selection
  const filterGroup = jobsSection().querySelector('[aria-label="Filter jobs"]')!;
  expect(filterGroup).not.toBeNull();
  const waitingOption = [...filterGroup.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Waiting",
  )!;
  expect(waitingOption).toBeDefined();
  await act(async () => waitingOption.click());

  expect(kpiTile("Waiting for you").getAttribute("aria-pressed")).toBe("true");
  expect(jobsSection().textContent).toContain("Waiting task");
  expect(jobsSection().textContent).not.toContain("Running task");
});

it("omits TodaySessionsCard when there are no jobs", async () => {
  mock.snapshot!.jobs = [];
  await render();
  expect(container.querySelector('section[aria-label="Active sessions"]')).toBeNull();
});
