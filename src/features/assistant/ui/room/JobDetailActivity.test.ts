// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AssistantRequest } from "../../../../shared/model/host-contracts/assistant";
import { JobDetailActivity } from "./JobDetailActivity";

let root: Root | undefined;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  act(() => root?.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/**
 * The Room recreates its request helper on every render, and a request can itself make the Room
 * render again. Activity must load once per job and retry, not once per Room render.
 */
it("reads a job's activity once even when the Room re-renders with a new request helper", async () => {
  const calls: AssistantRequest[] = [];
  function Room() {
    const [renders, setRenders] = useState(0);
    const request = async (input: AssistantRequest) => {
      calls.push(input);
      setRenders((value) => value + 1);
      return { ok: true, jobActivity: [] } as never;
    };
    return createElement(
      "div",
      { "data-renders": renders },
      createElement(JobDetailActivity, { jobId: "job-1", request }),
    );
  }
  root = createRoot(container);
  await act(async () => root!.render(createElement(Room)));
  for (let i = 0; i < 5; i++) await act(async () => {});
  expect(calls).toEqual([{ op: "jobs.activity", id: "job-1", limit: 50 }]);
  expect(container.textContent).toContain("No activity yet");
});

it("renders timeline tones for failure, problem, unknown and completed events with session actions", async () => {
  const opened: string[] = [];
  const request = async (_input: AssistantRequest) =>
    ({
      ok: true,
      jobActivity: [
        {
          id: "evt-fail",
          version: 1,
          createdAt: 4_000,
          updatedAt: 4_000,
          kind: "job.failed",
          summary: "Build failed <!-- assistant-event:e1 -->",
          jobId: "job-1",
          sessionId: "sess-1",
        },
        {
          id: "evt-problem",
          version: 1,
          createdAt: 3_000,
          updatedAt: 3_000,
          kind: "job.problem",
          summary: "Worker reported a blocker",
          jobId: "job-1",
        },
        {
          id: "evt-unknown",
          version: 1,
          createdAt: 2_000,
          updatedAt: 2_000,
          kind: "job.unknown",
          summary: "Dispatch unconfirmed",
          jobId: "job-1",
        },
        {
          id: "evt-done",
          version: 1,
          createdAt: 1_000,
          updatedAt: 1_000,
          kind: "action.completed",
          summary: "Verification passed",
          jobId: "job-1",
          operation: {
            identity: "op-1",
            tool: "vitest",
            target: "room",
            outcome: "completed",
          },
        },
      ],
    }) as never;

  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(JobDetailActivity, {
        jobId: "job-1",
        request,
        onOpenSession: (id) => opened.push(id),
      }),
    ),
  );
  for (let i = 0; i < 4; i++) await act(async () => {});

  const rows = [...container.querySelectorAll("ol li")];
  expect(rows).toHaveLength(4);
  expect(rows[0].textContent).toContain("Build failed");
  expect(rows[0].textContent).toContain("This step failed.");
  expect(rows[0].querySelector('[data-tone="danger"]')).not.toBeNull();
  expect(rows[1].textContent).toContain("Job problem");
  expect(rows[1].querySelector('[data-tone="danger"]')).not.toBeNull();
  expect(rows[2].textContent).toContain("Dispatch status unknown");
  expect(rows[2].querySelector('[data-tone="danger"]')).not.toBeNull();
  expect(rows[3].textContent).toContain("Verification passed");
  expect(rows[3].textContent).toContain("vitest · room");
  expect(rows[3].querySelector('[data-tone="success"]')).not.toBeNull();

  const openSessionBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Open session",
  );
  expect(openSessionBtn).toBeDefined();
  await act(async () => openSessionBtn!.click());
  expect(opened).toEqual(["sess-1"]);
});

it("shows an error state and retries when Try again is clicked", async () => {
  let attempt = 0;
  const request = async (_input: AssistantRequest) => {
    attempt += 1;
    if (attempt === 1) throw new Error("Network down");
    return {
      ok: true,
      jobActivity: [
        {
          id: "evt-ok",
          version: 1,
          createdAt: 1_000,
          updatedAt: 1_000,
          kind: "job.started",
          summary: "Recovered run",
          jobId: "job-1",
        },
      ],
    } as never;
  };

  root = createRoot(container);
  await act(async () =>
    root!.render(createElement(JobDetailActivity, { jobId: "job-1", request })),
  );
  for (let i = 0; i < 4; i++) await act(async () => {});

  expect(container.textContent).toContain("Could not load job details.");
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Try again",
  );
  expect(retry).toBeDefined();
  await act(async () => retry!.click());
  for (let i = 0; i < 4; i++) await act(async () => {});
  expect(container.textContent).toContain("Recovered run");
});
