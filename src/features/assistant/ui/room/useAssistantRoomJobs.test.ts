// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AssistantJobBatchError } from "../../model/assistantJobs";
import { useAssistantRoomJobs } from "./useAssistantRoomJobs";
import type { AssistantRoomCore } from "./useAssistantRoomState";

it.each(["working", "doneToday"])("opens exactly the %s counter's jobs", async (filter) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const dayStart = new Date().setHours(0, 0, 0, 0);
  const jobs = [
    { id: "planning", status: "planning", updatedAt: 1 },
    { id: "running", status: "running", updatedAt: 1 },
    { id: "stalled", status: "stalled", updatedAt: 1 },
    { id: "today", status: "done", updatedAt: dayStart, createdAt: 1 },
    { id: "yesterday", status: "done", updatedAt: dayStart - 1 },
  ];
  let visible: string[] = [];
  const core = {
    projects: [],
    snapshot: { jobs },
    selected: new Set(),
    query: "",
    filter,
    view: "Sessions",
    jobReview: null,
  } as unknown as AssistantRoomCore;
  function Harness() {
    visible = useAssistantRoomJobs(core).allJobs.map((job) => job.id);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    expect(visible).toEqual(filter === "working" ? ["planning", "running", "stalled"] : ["today"]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([false, true])("clears only the submitted job brief (newer edit=%s)", async (edited) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let text = "Submitted brief";
  let complete!: (ok: boolean) => void;
  let jobs!: ReturnType<typeof useAssistantRoomJobs>;
  const core = {
    environmentId: "host",
    jobText: text,
    jobReview: null,
    jobReviewFrozen: false,
    jobReviewEnvironment: { current: undefined },
    jobReviewClearComposer: { current: false },
    jobBatch: { current: { start: vi.fn() } },
    jobIntents: { current: {} },
    jobReviewWriter: { cancel: vi.fn(), clear: vi.fn() },
    selected: new Set(),
    projects: [],
    snapshot: undefined,
    setJobReviewFrozen: vi.fn(),
    setJobReview: vi.fn(),
    reviewIntent: () => "intent",
    setJobText: (value: string | ((current: string) => string)) => {
      text = typeof value === "function" ? value(text) : value;
    },
    run: () =>
      new Promise<boolean>((resolve) => {
        complete = resolve;
      }),
  } as unknown as AssistantRoomCore;
  function Harness() {
    jobs = useAssistantRoomJobs(core);
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Harness)));
    let pending!: Promise<void>;
    await act(async () => {
      pending = jobs.submitJobs({
        source: "Submitted brief",
        rows: [{ id: "draft" } as any],
        frozen: false,
      });
    });
    if (edited) text = "New unsent brief";
    await act(async () => {
      complete(true);
      await pending;
    });
    expect(text).toBe(edited ? "New unsent brief" : "");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("refreshes confirmed jobs and retains the frozen review after a partial start", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const failure = new AssistantJobBatchError([
    { idempotencyKey: "second", title: "Second", reason: "unconfirmed", message: "Receipt lost" },
  ]);
  const accepted: { id: string }[] = [];
  const batch = {
    accepted,
    start: vi.fn(async () => {
      accepted.push({ id: "first" });
      throw failure;
    }),
  };
  const refresh = vi.fn(async () => {});
  const clear = vi.fn();
  const core = {
    environmentId: "host",
    projects: [],
    selected: new Set(),
    jobBatch: { current: batch },
    jobReviewEnvironment: { current: undefined },
    jobReviewWriter: { cancel: vi.fn(), clear },
    setJobReviewFrozen: vi.fn(),
    visibleDraft: () => true,
    reviewedDraft: (row: unknown) => row,
    run: (_id: string, _label: string, action: () => Promise<void>) => action(),
    refresh,
  } as unknown as AssistantRoomCore;
  let jobs!: ReturnType<typeof useAssistantRoomJobs>;
  function Harness() {
    jobs = useAssistantRoomJobs(core);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    const review = { source: "jobs", rows: [{ id: "first" }, { id: "second" }], frozen: false };
    await expect(jobs.submitJobs(review as Parameters<typeof jobs.submitJobs>[0])).rejects.toBe(
      failure,
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(clear).not.toHaveBeenCalled();
    expect(core.jobBatch.current).toBe(batch);
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem("bycoda.assistant.job-review");
    vi.unstubAllGlobals();
  }
});
