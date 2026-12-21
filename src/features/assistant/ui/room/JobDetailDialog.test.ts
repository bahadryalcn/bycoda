// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AssistantJob } from "../../../../shared/model/host-contracts/assistant";

const clipboard = vi.hoisted(() => ({
  copyText: vi.fn(async (_text: string) => {}),
}));
vi.mock("../../../../platform/tauri/clipboard", () => ({
  copyText: clipboard.copyText,
}));

import { AssistantRoomContext, type AssistantRoom } from "./assistantRoomContext";
import { JobDetailDialog } from "./JobDetailDialog";

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  clipboard.copyText.mockClear();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

function makeJob(overrides: Partial<AssistantJob> = {}): AssistantJob {
  return {
    id: "job-inspect-42",
    version: 3,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_060_000,
    title: "Refactor control room",
    request: "Build the resizable job inspector and timeline.",
    projectId: "project-a",
    projectIds: ["project-a", "project-b"],
    status: "running",
    priority: "high",
    epicId: "epic-42",
    taskIds: ["task-1", "task-2"],
    sessionIds: ["session-alpha", "session-beta"],
    progress: { done: 1, total: 2 },
    summary: "Working through inspector header controls",
    tokens: 4250,
    idempotencyKey: "idem-42",
    dispatchState: "submitted",
    ...overrides,
  } as AssistantJob;
}

function makeRoom(
  openJob: AssistantJob | undefined,
  overrides: Partial<AssistantRoom> = {},
): AssistantRoom {
  const control = vi.fn();
  const reviewJobTasks = vi.fn();
  const setDetail = vi.fn();
  const setJobEdit = vi.fn();
  const onOpenSession = vi.fn();
  const assistantRequest = vi.fn(async () => ({ ok: true, jobActivity: [] }) as never);
  return {
    environmentId: "env-local",
    assistantRequest,
    projects: [
      { id: "project-a", path: "/a", name: "Alpha" },
      { id: "project-b", path: "/b", name: "Beta" },
    ],
    canSeeProject: () => true,
    privacy: { key: "scope-1" },
    scopeEpoch: { current: { key: "scope-1", value: 1 } },
    snapshot: { notes: [] },
    openJob,
    jobEdit: null,
    confirm: null,
    pending: null,
    error: null,
    run: vi.fn(async (_key, _label, action) => {
      await action();
      return true;
    }),
    setDetail,
    setJobEdit,
    setNoteEdit: vi.fn(),
    setView: vi.fn(),
    onOpenSession,
    props: {
      onReviewJobTasks: vi.fn(async () => {}),
    },
    control,
    reviewJobTasks,
    projectName: (id: string) =>
      id === "project-a" ? "Alpha" : id === "project-b" ? "Beta" : "Project unavailable",
    errorFor: () => null,
    ...overrides,
  } as unknown as AssistantRoom;
}

async function renderDialog(room: AssistantRoom) {
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(AssistantRoomContext.Provider, { value: room }, createElement(JobDetailDialog)),
    ),
  );
  for (let i = 0; i < 4; i++) await act(async () => {});
}

function findButton(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent?.trim() === label,
  );
}

it("renders a resizable inspector sheet with Copy job ID, badges, summary, linked sessions and quick controls", async () => {
  const job = makeJob();
  const room = makeRoom(job);
  await renderDialog(room);

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();

  // Resizable sash uses the inspector bounds (420..820, default 560).
  const sash = dialog!.querySelector<HTMLElement>('[role="separator"][aria-label="Resize panel"]');
  expect(sash).not.toBeNull();
  expect(sash!.getAttribute("aria-valuemin")).toBe("420");
  expect(sash!.getAttribute("aria-valuemax")).toBe("820");
  expect(sash!.getAttribute("aria-valuenow")).toBe("560");

  // Header action: Copy job ID.
  const copyButton = findButton("Copy job ID");
  expect(copyButton).toBeDefined();
  await act(async () => copyButton!.click());
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(clipboard.copyText).toHaveBeenCalledWith("job-inspect-42");

  // Status + Priority badges and Inspector Summary terms.
  expect(dialog!.textContent).toContain("Running");
  expect(dialog!.textContent).toContain("Priority: High");
  const terms = [...dialog!.querySelectorAll("dt")].map((node) => node.textContent?.trim());
  expect(terms).toEqual([
    "Lead project",
    "Participating projects",
    "Tokens",
    "Created",
    "Updated",
    "Sessions",
  ]);
  expect(dialog!.textContent).toContain("2 sessions");

  // Direct 1-click session jump buttons pass (sessionId, environmentId).
  const sessionButtons = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent?.trim() === "Open session",
  );
  expect(sessionButtons).toHaveLength(2);
  await act(async () => sessionButtons[1].click());
  expect(room.onOpenSession).toHaveBeenCalledWith("session-beta", "env-local");

  // Quick lifecycle controls without duplicate Review tasks buttons.
  const reviewButtons = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent?.trim() === "Review tasks",
  );
  expect(reviewButtons).toHaveLength(1);
  await act(async () => reviewButtons[0].click());
  expect(room.reviewJobTasks).toHaveBeenCalledWith(job);

  const pauseButton = findButton("Pause");
  expect(pauseButton).toBeDefined();
  await act(async () => pauseButton!.click());
  expect(room.control).toHaveBeenCalledWith(job, "pause");

  const stopButton = findButton("Stop");
  expect(stopButton).toBeDefined();
  await act(async () => stopButton!.click());
  expect(room.control).toHaveBeenCalledWith(job, "stop");

  const replanButton = findButton("Replan");
  expect(replanButton).toBeDefined();
  await act(async () => replanButton!.click());
  expect(room.setJobEdit).toHaveBeenCalledWith({
    job,
    mode: "replan",
    environmentId: "env-local",
    scopeKey: "scope-1",
  });
});

it("shows Resume for paused jobs and dispatches resume control", async () => {
  const pausedJob = makeJob({ status: "paused", sessionIds: ["session-only"] });
  const room = makeRoom(pausedJob);
  await renderDialog(room);

  expect(findButton("Pause")).toBeUndefined();
  const resumeButton = findButton("Resume");
  expect(resumeButton).toBeDefined();
  await act(async () => resumeButton!.click());
  expect(room.control).toHaveBeenCalledWith(pausedJob, "resume");

  // Single linked session shows 1 session badge + direct Open session button.
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.textContent).toContain("1 session");
  const openBtn = findButton("Open session");
  expect(openBtn).toBeDefined();
  await act(async () => openBtn!.click());
  expect(room.onOpenSession).toHaveBeenCalledWith("session-only", "env-local");
});
