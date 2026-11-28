// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import { VoiceSessionPicker, voiceReachableTargets } from "./VoicePanelChoices";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const turn = (startedAt: number) =>
  [{ id: `b${startedAt}`, role: "user", text: "hi", startedAt, durationMs: 0 }] as never;

function session(id: string, cwd: string, title: string, overrides: Partial<Session> = {}) {
  return { ...newSession("claude", cwd), id, title, ...overrides } as Session;
}

const sessions = [
  session("a1", "C:\\Projects\\alpha", "claude · Old chat", { blocks: turn(1_000) }),
  session("b1", "C:\\Projects\\beta", "Beta work", { busy: true, blocks: turn(9_000) }),
  session("a2", "C:\\Projects\\alpha", "Fresh chat", {
    blocks: turn(5_000),
    pendingOwnerApproval: true,
  }),
];

async function render(props: Partial<Parameters<typeof VoiceSessionPicker>[0]> = {}) {
  await act(async () =>
    root.render(
      createElement(VoiceSessionPicker, {
        sessions,
        activeId: "a2",
        pinned: null,
        onPin: vi.fn(),
        onNewSession: vi.fn(),
        ...props,
      }),
    ),
  );
}

async function open() {
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
}

const groups = () =>
  [...document.body.querySelectorAll<HTMLElement>('[role="group"]')].map((group) => ({
    heading: document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent,
    rows: [...group.querySelectorAll<HTMLElement>('[role="option"]')],
  }));

it("groups targets by project, newest project first, with a new-session row then sessions by activity", async () => {
  await render();
  await open();
  const listed = groups();
  expect(listed.map((group) => group.heading)).toEqual(["beta", "alpha"]);
  expect(listed[1].rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("New session in this project"),
    expect.stringContaining("Fresh chat"),
    expect.stringContaining("Old chat"),
  ]);
});

it("gives every option a project icon and a status from the session model", async () => {
  await render();
  await open();
  const rows = groups().flatMap((group) => group.rows);
  expect(rows).toHaveLength(5);
  for (const row of rows) expect(row.querySelector("svg, img")).not.toBeNull();
  const text = (title: string) => rows.find((row) => row.textContent?.includes(title))!.textContent;
  expect(text("Beta work")).toContain("Working");
  expect(text("Fresh chat")).toContain("Waiting on you");
  expect(text("Old chat")).toContain("Idle");
});

it("labels sessions without the stored harness prefix", async () => {
  await render();
  await open();
  const labels = groups().flatMap((group) => group.rows.map((row) => row.textContent));
  expect(labels.some((label) => label?.includes("Old chat"))).toBe(true);
  expect(labels.some((label) => label?.includes("claude ·"))).toBe(false);
});

it("shows the selected project icon, project name and session title in the trigger", async () => {
  await render({ pinned: "b1" });
  const trigger = container.querySelector<HTMLButtonElement>("button")!;
  expect(trigger.textContent).toContain("beta");
  expect(trigger.textContent).toContain("Beta work");
  expect(trigger.querySelector("svg, img")).not.toBeNull();
});

it("keeps Follow active session first and names the project and session it follows", async () => {
  await render();
  await open();
  const first = document.body.querySelector<HTMLElement>('[role="option"]')!;
  expect(first.textContent).toContain("Follow active session");
  expect(first.textContent).toContain("alpha");
  expect(first.textContent).toContain("Fresh chat");
});

it("pins a session and starts a new one in the group's project", async () => {
  const onPin = vi.fn();
  const onNewSession = vi.fn();
  await render({ onPin, onNewSession });
  await open();
  const row = (text: string) =>
    [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
      item.textContent?.includes(text),
    )!;
  await act(async () => row("Beta work").click());
  expect(onPin).toHaveBeenCalledWith("b1");
  await open();
  await act(async () =>
    groups()[1]
      .rows.find((item) => item.textContent?.includes("New session"))!
      .click(),
  );
  expect(onNewSession).toHaveBeenCalledWith("C:\\Projects\\alpha");
});

it("offers a new session for a visible project that has no sessions yet", async () => {
  await render({
    projects: [
      { path: "C:\\Projects\\alpha" },
      { path: "C:\\Projects\\beta" },
      { path: "C:\\Projects\\empty" },
    ],
  });
  await open();
  const listed = groups();
  const empty = listed.find((group) => group.heading === "empty")!;
  expect(empty.rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("New session in this project"),
  ]);
  expect(listed.map((group) => group.heading)).toEqual(["beta", "alpha", "empty"]);
});

it("disambiguates groups whose projects share a display name with the parent folder", async () => {
  await render({
    sessions: [
      session("x1", "C:\\Work\\one\\app", "First"),
      session("y1", "C:\\Work\\two\\app", "Second"),
    ],
    activeId: "x1",
  });
  await open();
  expect(groups().map((group) => group.heading)).toEqual(["app (one)", "app (two)"]);
});

it("keeps unreachable projects out of the targets", () => {
  const reachable = voiceReachableTargets({
    sessions,
    projects: [{ path: "C:\\Projects\\alpha" }, { path: "C:\\Projects\\beta" }],
    locked: (path) => path === "C:\\Projects\\beta",
  });
  expect(reachable.sessions.map((item) => item.id).sort()).toEqual(["a1", "a2"]);
  expect(reachable.projects?.map((item) => item.path)).toEqual(["C:\\Projects\\alpha"]);
  // A session outside the visible project list is not reachable either.
  expect(
    voiceReachableTargets({
      sessions,
      projects: [{ path: "C:\\Projects\\beta" }],
      locked: () => false,
    }).sessions.map((item) => item.id),
  ).toEqual(["b1"]);
  // Without a project list only the lock decides.
  expect(
    voiceReachableTargets({ sessions, locked: (path) => path.endsWith("alpha") }).sessions.map(
      (item) => item.id,
    ),
  ).toEqual(["b1"]);
});
