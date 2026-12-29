// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CrewRunView } from "../model/crewClient";
import { CrewWorkDetail } from "./CrewWorkDetail";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const agent = (id: string, role: string, name: string) => ({
  id,
  name,
  role,
  selection: "fixed",
  candidates: [],
});

function run(status: "active" | "paused"): CrewRunView {
  return {
    id: "run",
    title: "Ship the release",
    status,
    updatedAt: 1,
    coordinatorStatus: "idle",
    coordinatorSessionId: "lead-session",
    definition: {
      id: "def",
      name: "Team",
      agents: [agent("lead", "coordinator", "Team Lead"), agent("dev", "specialist", "Developer")],
    },
    tasks: [],
    messages: [],
    assignments: [],
  } as unknown as CrewRunView;
}

async function render(
  view: CrewRunView,
  call = vi.fn().mockResolvedValue({}),
  extra: { coordinatorInline?: boolean } = {},
) {
  await act(async () =>
    root.render(
      createElement(CrewWorkDetail, {
        ...extra,
        run: view,
        catalog: { providers: [] } as never,
        pending: false,
        pendingAction: null,
        canOpen: true,
        canDelete: false,
        ownerTools: { machineId: "m", call, tasksSupported: true },
        onOpen: vi.fn(),
        onPause: vi.fn(),
        onStop: vi.fn(),
        onDelete: vi.fn(),
      }),
    ),
  );
  return call;
}

const button = (name: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === name);

it("shows Resume as the paused signal, with history as the only disclosure", async () => {
  await render(run("paused"));
  expect(button("Resume")).toBeTruthy();
  expect(button("Pause")).toBeUndefined();
  expect(container.textContent).not.toContain("Work is paused");
  const disclosures = [...container.querySelectorAll("details")];
  expect(disclosures).toHaveLength(1);
  expect(disclosures[0]!.querySelector("summary")?.textContent).toContain("History");
});

it("offers Pause and Stop while active and one composer to the lead", async () => {
  await render(run("active"));
  expect(button("Pause")).toBeTruthy();
  expect(button("Stop")).toBeTruthy();
  expect(container.querySelectorAll("textarea")).toHaveLength(1);
  expect(button("Send")).toBeTruthy();
});

it("sends a note to the lead through the existing request operation", async () => {
  const call = await render(run("active"));
  const box = container.querySelector("textarea")!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(box, "Check the logs");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Send")!.click());
  expect(call).toHaveBeenCalledWith(
    "crews.request",
    expect.objectContaining({ runId: "run", text: expect.stringContaining("Check the logs") }),
  );
});

it("lists the lead's session unless its conversation is already shown inline", async () => {
  await render(run("active"));
  expect(container.querySelector('[role="list"][aria-label="Sessions"]')).not.toBeNull();
  act(() => root.render(null));
  await render(run("active"), vi.fn().mockResolvedValue({}), { coordinatorInline: true });
  expect(container.querySelector('[role="list"][aria-label="Sessions"]')).toBeNull();
});

it("states the run once: no timeline, no second status line and no team picker", async () => {
  await render(run("active"));
  expect(container.textContent).not.toContain("Timeline");
  expect(container.querySelector('[role="group"][aria-label="Team"] button')).toBeNull();
});

it("shows coordinator model wait with optional reset time and without unavailable session label", async () => {
  const future = Date.now() + 30 * 60_000;
  const waiting: CrewRunView = {
    ...run("active"),
    coordinatorSessionId: undefined,
    coordinatorStatus: undefined,
    routingWait: { nextResetAt: future },
  };
  await render(waiting);
  expect(container.textContent).toContain("Waiting for model");
  expect(container.textContent).toContain("Waiting for an eligible model. Next check around");
  expect(container.textContent).not.toContain("No assignments yet");
  expect(container.textContent).not.toContain("Session unavailable");
  expect(button("Answer")).toBeUndefined();

  // Without a future reset time, omit the time clause.
  act(() => root.render(null));
  await render({ ...waiting, routingWait: {} });
  expect(container.textContent).toContain("Waiting for an eligible model.");
  expect(container.textContent).not.toContain("Next check around");
});

it("shows assignment model waits without raw RPC wording and keeps Answer only for real requests", async () => {
  const future = Date.now() + 30 * 60_000;
  const routingMessage = {
    id: "routing:a1",
    from: "lead-session",
    text: "Assignment a1 is waiting for an eligible model. Retry the same crews.assign request when notified; keep its original request ID and inputs.",
    createdAt: 1000,
    routingWait: { memberId: "dev", required: [], nextResetAt: future },
  };
  await render({
    ...run("active"),
    messages: [routingMessage],
  });
  expect(container.textContent).toContain(
    "Developer: waiting for an eligible model. Next check around",
  );
  expect(container.textContent).not.toContain("crews.assign");
  expect(container.textContent).not.toContain("Needs decision");
  expect(button("Answer")).toBeUndefined();

  // History disclosure should also avoid raw RPC wording.
  const summary = container.querySelector("details summary") as HTMLElement;
  await act(async () => summary.click());
  expect(container.textContent).not.toContain("crews.assign");

  // Mixed with a real owner request: Answer appears only for the real request.
  act(() => root.render(null));
  await render({
    ...run("active"),
    messages: [
      routingMessage,
      { id: "real-1", from: "lead-session", text: "Should we deploy?", createdAt: 2000 },
    ],
  });
  const answerButtons = [...container.querySelectorAll("button")].filter(
    (item) => item.textContent?.trim() === "Answer",
  );
  expect(answerButtons).toHaveLength(1);
  expect(container.textContent).toContain("Needs decision: Should we deploy?");
  expect(container.textContent).toContain("Developer: waiting for an eligible model.");
  expect(container.textContent).not.toContain("crews.assign");
});

it("shows a preview notice for clipped messages and expands full stored text via crews.get", async () => {
  const fullText = `${"Long detail ".repeat(100)}FINAL_SENTENCE`;
  const call = vi.fn().mockResolvedValue({
    ...run("active"),
    messages: [{ id: "m-long", from: "lead-session", text: fullText, createdAt: 1000 }],
  });
  await render(
    {
      ...run("active"),
      messages: [
        {
          id: "m-exact",
          from: "lead-session",
          text: "x".repeat(1000),
          createdAt: 900,
        },
        {
          id: "m-long",
          from: "lead-session",
          text: fullText.slice(0, 1000),
          createdAt: 1000,
          previewTruncated: true,
        },
      ],
    },
    call,
  );
  // Only the flagged preview gets the notice and expansion button (in the alert and in history); exact fit does not.
  const allExpandButtons = [...container.querySelectorAll("button")].filter(
    (item) => item.textContent?.trim() === "Show full message",
  );
  const requestExpandButtons = allExpandButtons.filter((item) => !item.closest("details"));
  const historyExpandButtons = allExpandButtons.filter((item) => Boolean(item.closest("details")));
  expect(requestExpandButtons).toHaveLength(1);
  expect(historyExpandButtons).toHaveLength(1);
  expect(container.textContent).toContain("Showing a preview.");
  expect(container.textContent).not.toContain("FINAL_SENTENCE");

  await act(async () => requestExpandButtons[0]!.click());
  expect(call).toHaveBeenCalledWith("crews.get", { runId: "run" });
  expect(container.textContent).toContain("FINAL_SENTENCE");
  expect(container.textContent).not.toContain("Showing a preview.");
});

it("lets resolved clipped messages in history load full stored text via crews.get", async () => {
  const fullText = `${"Resolved long detail ".repeat(80)}FINAL_RESOLVED_SENTENCE`;
  const call = vi.fn().mockResolvedValue({
    ...run("active"),
    messages: [
      {
        id: "m-resolved",
        from: "lead-session",
        text: fullText,
        createdAt: 1000,
        resolvedAt: 2000,
      },
    ],
  });
  await render(
    {
      ...run("active"),
      messages: [
        {
          id: "m-exact-resolved",
          from: "lead-session",
          text: "x".repeat(1000),
          createdAt: 900,
          resolvedAt: 950,
        },
        {
          id: "m-resolved",
          from: "lead-session",
          text: fullText.slice(0, 1000),
          createdAt: 1000,
          resolvedAt: 2000,
          previewTruncated: true,
        },
      ],
    },
    call,
  );
  // Resolved messages leave the pending requests list.
  expect(container.textContent).not.toContain("Needs decision");

  // Open History disclosure.
  const summary = container.querySelector("details summary") as HTMLElement;
  await act(async () => summary.click());

  const expandButtons = [...container.querySelectorAll("button")].filter(
    (item) => item.textContent?.trim() === "Show full message",
  );
  expect(expandButtons.length).toBeGreaterThanOrEqual(1);
  expect(container.textContent).toContain("Showing a preview.");
  expect(container.textContent).not.toContain("FINAL_RESOLVED_SENTENCE");

  await act(async () => expandButtons[0]!.click());
  expect(call).toHaveBeenCalledWith("crews.get", { runId: "run" });
  expect(container.textContent).toContain("FINAL_RESOLVED_SENTENCE");
  expect(container.textContent).not.toContain("Showing a preview.");
});
