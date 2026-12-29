// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setConnectionErrorGate } from "../../../shared/ui/connectionErrorGate";

const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../model/crewClient", () => ({ useProjectCrews: () => state.current }));
import { CrewTaskPicker } from "./CrewTaskPicker";

afterEach(() => {
  setConnectionErrorGate(null);
  vi.unstubAllGlobals();
});

async function render(props: { value?: string }, onValidityChange = vi.fn()) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(CrewTaskPicker, {
        cwd: "C:/project",
        machineId: "host",
        onChange: () => {},
        onValidityChange,
        ...props,
      }),
    ),
  );
  return {
    container,
    rerender: async (nextProps: { value?: string } = props) => {
      await act(async () =>
        root.render(
          createElement(CrewTaskPicker, {
            cwd: "C:/project",
            machineId: "host",
            onChange: () => {},
            onValidityChange,
            ...nextProps,
          }),
        ),
      );
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

const crews = (taskExecutionSupported: boolean) => ({
  data: {
    machine: { id: "host" },
    taskExecutionSupported,
    definitions: [{ id: "crew-1", name: "Review crew" }],
  },
  error: null,
  isFetching: false,
  refetch: vi.fn(),
});

it("shows the saved crew by name and reports it valid", async () => {
  state.current = crews(true);
  const valid = vi.fn();
  const view = await render({ value: "crew-1" }, valid);
  expect(
    view.container.querySelector("button[aria-haspopup='dialog'][aria-label^='Crew:']")
      ?.textContent,
  ).toContain("Review crew");
  expect(valid).toHaveBeenLastCalledWith(true);
  await view.unmount();
});

it("says so and reports invalid for a saved crew the host cannot run", async () => {
  state.current = crews(false);
  const valid = vi.fn();
  const view = await render({ value: "crew-1" }, valid);
  expect(view.container.textContent).toContain(
    "Connect a computer running an updated version of bycoda",
  );
  expect(valid).toHaveBeenLastCalledWith(false);
  view.unmount();
});

it("shows loading copy without a replacement warning on initial load and graced failures", async () => {
  vi.useFakeTimers();
  try {
    state.current = { data: undefined, error: null, isFetching: true, refetch: vi.fn() };
    const valid = vi.fn();
    const view = await render({ value: "crew-1" }, valid);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(view.container.textContent).toContain("Loading crews…");
    expect(view.container.textContent).not.toContain("choose an available crew");
    expect(valid).toHaveBeenLastCalledWith(false);

    state.current = {
      data: undefined,
      error: new Error("timeout"),
      pendingFailure: true,
      isFetching: false,
      refetch: vi.fn(),
    };
    await view.rerender({ value: "crew-1" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(view.container.textContent).toContain("Loading crews…");
    expect(view.container.textContent).not.toContain("Could not load the crews");
    expect(view.container.textContent).not.toContain("choose an available crew");
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it("shows a clean retryable error without raw text or replacement warning and recovers with the same ID", async () => {
  const refetch = vi.fn().mockResolvedValue(undefined);
  const raw = "SQLITE_BUSY: database is locked";
  state.current = {
    data: undefined,
    error: new Error(raw),
    visibleError: "bycoda on this computer rejected the request.",
    errorDetails: raw,
    pendingFailure: false,
    isFetching: false,
    refetch,
  };
  const valid = vi.fn();
  const view = await render({ value: "crew-1" }, valid);
  expect(view.container.textContent).toContain("Could not load the crews for this project.");
  expect(view.container.textContent).not.toContain(raw);
  expect(view.container.textContent).not.toContain("choose an available crew");
  expect(valid).toHaveBeenLastCalledWith(false);

  const retry = [...view.container.querySelectorAll("button")].find(
    (entry) => entry.textContent === "Retry",
  )!;
  expect(retry).toBeTruthy();
  await act(async () => retry.click());
  expect(refetch).toHaveBeenCalledOnce();

  state.current = crews(true);
  await view.rerender({ value: "crew-1" });
  expect(valid).toHaveBeenLastCalledWith(true);
  expect(
    view.container.querySelector("button[aria-haspopup='dialog'][aria-label^='Crew:']")
      ?.textContent,
  ).toContain("Review crew");
  view.unmount();
});

it("suppresses both local error and missing-crew warning when handled centrally", async () => {
  setConnectionErrorGate(() => true);
  state.current = {
    data: undefined,
    error: new Error("Machine is unreachable"),
    visibleError: "Not connected",
    errorDetails: "Machine is unreachable",
    pendingFailure: false,
    isFetching: false,
    refetch: vi.fn(),
  };
  const valid = vi.fn();
  const view = await render({ value: "crew-1" }, valid);
  expect(view.container.textContent).not.toContain("Could not load the crews");
  expect(view.container.textContent).not.toContain("choose an available crew");
  expect(valid).toHaveBeenLastCalledWith(false);
  view.unmount();
});

it("retains a cached matching crew across a failed refresh and reports missing only on genuine deletion", async () => {
  state.current = {
    ...crews(true),
    error: new Error("temporary failure"),
    visibleError: "Temporary error",
    errorDetails: "temporary failure",
    pendingFailure: false,
  };
  const valid = vi.fn();
  const view = await render({ value: "crew-1" }, valid);
  expect(valid).toHaveBeenLastCalledWith(true);
  expect(view.container.textContent).not.toContain("choose an available crew");

  state.current = {
    data: { machine: { id: "host" }, taskExecutionSupported: true, definitions: [] },
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  };
  await view.rerender({ value: "crew-1" });
  expect(valid).toHaveBeenLastCalledWith(false);
  expect(view.container.textContent).toContain("choose an available crew");
  view.unmount();
});

it("treats a stale empty same-machine cache with a failed refresh as failed and recovers on retry", async () => {
  const refetch = vi.fn().mockResolvedValue(undefined);
  state.current = {
    data: { machine: { id: "host" }, taskExecutionSupported: true, definitions: [] },
    error: new Error("Host rejected: temporary error"),
    visibleError: "Temporary error",
    errorDetails: "Host rejected: temporary error",
    pendingFailure: false,
    isFetching: false,
    refetch,
  };
  const valid = vi.fn();
  const view = await render({ value: "crew-1" }, valid);
  expect(valid).toHaveBeenLastCalledWith(false);
  expect(view.container.textContent).toContain("Could not load the crews for this project.");
  expect(view.container.textContent).not.toContain("choose an available crew");

  const retry = [...view.container.querySelectorAll("button")].find(
    (entry) => entry.textContent === "Retry",
  )!;
  expect(retry).toBeTruthy();
  await act(async () => retry.click());
  expect(refetch).toHaveBeenCalledOnce();

  state.current = crews(true);
  await view.rerender({ value: "crew-1" });
  expect(valid).toHaveBeenLastCalledWith(true);
  expect(
    view.container.querySelector("button[aria-haspopup='dialog'][aria-label^='Crew:']")
      ?.textContent,
  ).toContain("Review crew");
  view.unmount();
});
