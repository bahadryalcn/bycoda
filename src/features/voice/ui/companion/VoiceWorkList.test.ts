// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VoiceWorkEntry } from "../../model/voiceWorkLedger";
import { VoiceWorkList, voiceWorkStatus } from "./VoiceWorkList";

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
  vi.unstubAllGlobals();
});

const entry = (overrides: Partial<VoiceWorkEntry> = {}): VoiceWorkEntry => ({
  id: "w1",
  tool: "app_tool_call",
  action: "workspace.sessions.create",
  request: "build a game",
  startedAt: Date.now() - 5 * 60_000,
  status: "done",
  sessionIds: [`session-${overrides.id ?? "w1"}`],
  jobIds: [],
  projectPath: "C:\\Projects\\games",
  title: "Snake game",
  progress: "working",
  ...overrides,
});

it("renders nothing while the ledger is empty", async () => {
  await act(async () =>
    root.render(createElement(VoiceWorkList, { entries: [], onOpenSession: vi.fn() })),
  );
  expect(container.innerHTML).toBe("");
});

it("lists title, project and status, and opens an entry's session", async () => {
  const onOpenSession = vi.fn();
  const work = entry();
  await act(async () =>
    root.render(
      createElement(VoiceWorkList, {
        entries: [work, entry({ id: "w2", title: undefined, sessionIds: [], jobIds: ["j1"] })],
        onOpenSession,
      }),
    ),
  );
  expect(container.textContent).toContain("Work started by voice");
  expect(container.textContent).toContain("Snake game");
  expect(container.textContent).toContain("games");
  expect(container.textContent).toContain("Working");
  // Never the raw action id: a title-less row shows what the owner asked.
  expect(container.textContent).toContain("build a game");
  expect(container.textContent).not.toMatch(/sessions[ .]create/u);
  const first = container.querySelector<HTMLButtonElement>('[data-voice-work-id="w1"]')!;
  await act(async () => first.click());
  expect(onOpenSession).toHaveBeenCalledWith(work);
  const jobOnly = container.querySelector<HTMLButtonElement>('[data-voice-work-id="w2"]')!;
  expect(jobOnly.disabled).toBe(true);
});

it("maps dispatch and progress to one status", () => {
  expect(voiceWorkStatus(entry({ status: "running", progress: undefined }))[1]).toBe("Starting");
  expect(voiceWorkStatus(entry({ status: "uncertain", progress: undefined }))[0]).toBe("needs-you");
  expect(voiceWorkStatus(entry({ progress: "failed" }))[0]).toBe("failed");
  expect(voiceWorkStatus(entry({ progress: "finished" }))[1]).toBe("Finished");
  expect(voiceWorkStatus(entry({ progress: undefined }))[1]).toBe("Started");
});

const render = (entries: VoiceWorkEntry[], now?: () => number) =>
  act(async () =>
    root.render(createElement(VoiceWorkList, { entries, onOpenSession: vi.fn(), now })),
  );

it("shows repeated calls about one session as one row", async () => {
  await render([
    entry({ id: "c", sessionIds: ["s1"], startedAt: Date.now() }),
    entry({ id: "b", sessionIds: ["s1"], title: undefined }),
    entry({ id: "a", sessionIds: ["s1"], title: undefined }),
  ]);
  expect(container.querySelectorAll("[data-voice-work-id]")).toHaveLength(1);
  expect(container.textContent).toContain("Snake game");
  expect(container.textContent).not.toContain("build a game");
});

it("groups rows under one header per project", async () => {
  const now = Date.UTC(2026, 0, 1);
  await render(
    [
      entry({
        id: "a",
        projectPath: "C:/Projects/games",
        title: "Snake game",
        startedAt: now - 3_000,
      }),
      entry({
        id: "b",
        projectPath: "C:/Projects/site",
        title: "Landing page",
        startedAt: now - 2_000,
      }),
      entry({ id: "c", projectPath: "C:/Projects/games", title: "Tetris", startedAt: now - 1_000 }),
    ],
    () => now,
  );
  const headings = [...container.querySelectorAll("h4")].map(
    (node) => node.lastElementChild?.textContent,
  );
  expect(headings).toEqual(["games", "site"]);
  const games = container.querySelector("h4")!.closest("[data-voice-work-group]")!;
  expect(games.textContent).toContain("Snake game");
  expect(games.textContent).toContain("Tetris");
  expect(games.textContent).not.toContain("Landing page");
});

it("drops the harness prefix and badges the harness only when several are listed", async () => {
  await render([entry({ title: "claude · Snake game" })]);
  expect(container.textContent).toContain("Snake game");
  expect(container.textContent).not.toContain("claude ·");
  expect(container.textContent).not.toContain("Claude");
  await render([
    entry({ id: "a", title: "claude · Snake game" }),
    entry({ id: "b", title: "codex · Tetris" }),
  ]);
  expect(container.textContent).not.toContain("claude ·");
  expect(container.textContent).toContain("Claude");
  expect(container.textContent).toContain("Codex");
});

it("names a created project and finishes it once its folder exists", async () => {
  await render([
    entry({
      action: "workspace.projects.create",
      projectPath: "C:/Projects/Atlas",
      title: undefined,
      sessionIds: [],
      progress: "finished",
    }),
  ]);
  expect(container.querySelector("h4")?.lastElementChild?.textContent).toBe("Atlas");
  expect(container.textContent).toContain("Finished");
});

it("shows a stalled session as needing attention, and a created project with a fixed label", async () => {
  expect(voiceWorkStatus(entry({ progress: "stalled" }))).toEqual(["needs-you", "Stalled"]);
  await render([
    entry({
      action: "workspace.projects.create",
      projectPath: "C:/Projects/Atlas",
      sessionIds: [],
      title: undefined,
      progress: "finished",
    }),
  ]);
  const row = container.querySelector("[data-voice-work-id]")!.closest("li")!;
  expect(row.textContent).toContain("Project created");
  expect(row.textContent).not.toContain("Atlas");
});

it("shows a waiting session as needing the owner", async () => {
  expect(voiceWorkStatus(entry({ progress: "waiting" }))).toEqual(["needs-you", "Waiting on you"]);
  await render([entry({ progress: "waiting" })]);
  expect(container.textContent).toContain("Waiting on you");
});

it("moves finished work older than a day behind a toggle", async () => {
  const now = Date.now();
  await render(
    [
      entry({ id: "new", title: "Fresh", progress: "working" }),
      entry({
        id: "old",
        title: "Stale",
        progress: "finished",
        startedAt: now - 30 * 3_600_000,
        settledAt: now - 26 * 3_600_000,
      }),
    ],
    () => now,
  );
  expect(container.textContent).toContain("Show older (1)");
  const details = container.querySelector("details")!;
  expect(details.contains(container.querySelector('[data-voice-work-id="old"]'))).toBe(true);
  expect(details.contains(container.querySelector('[data-voice-work-id="new"]'))).toBe(false);
});
