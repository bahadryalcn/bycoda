// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { VoiceToolActivityEntry } from "../model/voiceToolActivity";
import { VoiceToolActivityPanel } from "./VoiceToolActivityPanel";

let root: Root | undefined;
let container: HTMLDivElement;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const entries: VoiceToolActivityEntry[] = [
  {
    id: "a",
    name: "workspace.sessions.list",
    target: "Alpha",
    projectPath: "/alpha",
    requestId: "req-1",
    startedAt: Date.now(),
    state: "running",
  },
  {
    id: "b",
    name: "workspace.sessions.list",
    target: "Beta",
    projectPath: "/beta",
    requestId: "req-2",
    startedAt: Date.now(),
    state: "waiting-owner",
  },
];

/** Renders the panel and opens its popover, the same way a user reaches the rows. */
async function renderOpen(onStopWaiting = vi.fn(), shown = entries) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(createElement(VoiceToolActivityPanel, { entries: shown, onStopWaiting })),
  );
  await act(async () => (container.querySelector("button") as HTMLButtonElement).click());
  return onStopWaiting;
}

it("gives each stop button a name that identifies its own action", async () => {
  await renderOpen();
  const names = [...document.querySelectorAll<HTMLButtonElement>("li button")].map((button) =>
    button.getAttribute("aria-label"),
  );
  expect(names).toEqual([
    "Stop waiting for workspace.sessions.list · Alpha · req-1",
    "Stop waiting for workspace.sessions.list · Beta · req-2",
  ]);
  expect(new Set(names).size).toBe(names.length);
});

it("shows the target in the row and keeps the technical id out of the visible text", async () => {
  await renderOpen();
  const rows = [...document.querySelectorAll("li")];
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain("Alpha");
  for (const [index, id] of ["req-1", "req-2"].entries()) {
    expect(rows[index].textContent).not.toContain(id);
    expect(rows[index].querySelector("details")).toBeNull();
  }
});

it("stops only the entry whose named button was pressed", async () => {
  const onStopWaiting = await renderOpen();
  const second = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Stop waiting for workspace.sessions.list · Beta · req-2"]',
  );
  await act(async () => second!.click());
  expect(onStopWaiting).toHaveBeenCalledWith("b");
});

it("shows live actions first, then each finished result once with the newest first", async () => {
  const finished = (id: string, name: string, state: "returned" | "failed" = "returned") => ({
    ...entries[0]!,
    id,
    name,
    state,
    elapsedMs: 200,
  });
  await renderOpen(vi.fn(), [
    finished("1", "workspace.sessions.read"),
    finished("2", "workspace.usage.report", "failed"),
    finished("3", "workspace.sessions.read"),
    { ...entries[0]!, id: "4" },
  ]);
  const rows = [...document.querySelectorAll("li")];
  expect(rows.map((row) => row.dataset.state)).toEqual(["running", "returned", "failed"]);
  expect(rows[1]!.textContent).toContain("sessions read");
  expect(rows[1]!.textContent).toMatch(/2 times/);
  // Every action has the same target, so it is shown once instead of in each row.
  expect(document.body.textContent!.split("Alpha")).toHaveLength(2);
});

it("keeps each live action in its own row, also for the same call", async () => {
  await renderOpen(vi.fn(), [entries[0]!, { ...entries[0]!, id: "c", requestId: "req-3" }]);
  expect(document.querySelectorAll("li")).toHaveLength(2);
});

it("shows why an action failed and never merges failures with different reasons", async () => {
  const stop = (id: string, reason: string): VoiceToolActivityEntry => ({
    ...entries[0]!,
    id,
    name: "workspace.sessions.stop",
    state: "failed",
    elapsedMs: 200,
    reason,
  });
  await renderOpen(vi.fn(), [
    stop("1", "The shop is offline."),
    stop("2", "[DESKTOP_RELAY_TIMEOUT] No reply within 20s"),
    stop("3", "The shop is offline."),
  ]);
  const rows = [...document.querySelectorAll("li")];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toContain("sessions stopFailedThe shop is offline.");
  expect(rows[0]!.textContent).toMatch(/2 times/);
  expect(rows[1]!.textContent).toContain("The desktop did not respond.");
  expect(rows[1]!.textContent).not.toContain("DESKTOP_RELAY_TIMEOUT");
});
