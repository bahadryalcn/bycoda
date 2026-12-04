// @vitest-environment happy-dom
import {
  act,
  createElement,
  Profiler,
  type ComponentProps,
  type ProfilerOnRenderCallback,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { appendFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Sidebar } from "./Sidebar";
import { resetRetainedState } from "../../shared/hooks/useRetainedState";

/** Called once per SessionCard render. */
const cards = vi.hoisted(() => ({ renders: 0 }));
vi.mock("../../features/sessions/hooks/useUnsentComposerDraft", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../features/sessions/hooks/useUnsentComposerDraft")>();
  return {
    ...real,
    useUnsentComposerDraft: (...args: Parameters<typeof real.useUnsentComposerDraft>) => {
      cards.renders += 1;
      return real.useUnsentComposerDraft(...args);
    },
  };
});
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke: vi.fn(async () => undefined),
}));
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: () => null,
  useProjectsDiffStats: () => [],
}));
vi.mock("../../features/source-control/hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ data: undefined, refresh: async () => false }),
}));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({ FileTree: () => null }));

const PROJECT = "/workspace/project";
const NOW = Date.UTC(2026, 11, 1, 12);
const MINUTE = 60_000;
/** Repetitions of each scenario; the reported figure is the median. */
const RUNS = Number(process.env.RENDER_COST_RUNS ?? 1);

type Props = ComponentProps<typeof Sidebar>;
type Measure = { commits: number; cards: number; ms: number };

let container: HTMLDivElement;
let root: Root;
let props: Props;
const profile = { commits: 0, ms: 0 };
const onRender: ProfilerOnRenderCallback = (_id, _phase, actualDuration) => {
  profile.commits += 1;
  profile.ms += actualDuration;
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetRetainedState();
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-index") ? 64 : 480;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  props = {
    cwd: PROJECT,
    open: true,
    // 200 sessions, newest first, with a few pinned ones.
    sessions: Array.from({ length: 200 }, (_, index) => ({
      id: `session-${index}`,
      cwd: PROJECT,
      harness: index % 3 ? ("codex" as const) : ("claude" as const),
      model: "",
      runtimeMode: "supervised" as const,
      title: `Conversation ${index}`,
      createdAt: NOW - index * MINUTE,
      updatedAt: NOW - index * MINUTE,
      lastActivityAt: NOW - index * MINUTE,
      pinned: index % 50 === 7,
    })),
    busySessionIds: new Set(),
    approvalSessionIds: new Set(),
    activeSessionId: "session-0",
    recents: [
      { path: PROJECT, openedAt: NOW },
      { path: "/workspace/api", openedAt: NOW - MINUTE },
      { path: "/workspace/site", openedAt: NOW - 2 * MINUTE },
    ],
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn(),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function draw(next: Partial<Props> = {}) {
  props = { ...props, ...next };
  await act(async () =>
    root.render(
      createElement(Profiler, { id: "sidebar", onRender }, createElement(Sidebar, props)),
    ),
  );
}

async function settle() {
  for (let i = 0; i < 3; i += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function measure(step: () => Promise<void>): Promise<Measure> {
  await settle();
  profile.commits = 0;
  profile.ms = 0;
  cards.renders = 0;
  await step();
  await settle();
  return { commits: profile.commits, cards: cards.renders, ms: profile.ms };
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** Mounts a fresh sidebar per run and reports the median of each metric. */
async function scenario(name: string, step: () => Promise<void>) {
  const runs: Measure[] = [];
  for (let run = 0; run < RUNS; run += 1) {
    act(() => root.unmount());
    root = createRoot(container);
    resetRetainedState();
    props = { ...props, activeSessionId: "session-0" };
    await draw();
    await settle();
    runs.push(await measure(step));
  }
  const result = {
    scenario: `sidebar:${name}`,
    commits: median(runs.map((r) => r.commits)),
    cards: median(runs.map((r) => r.cards)),
    ms: Number(median(runs.map((r) => r.ms)).toFixed(2)),
    mountedCards: container.querySelectorAll("[data-session-card]").length,
  };
  // RENDER_COST_OUT collects the figures for an A/B comparison across checkouts.
  if (process.env.RENDER_COST_OUT)
    appendFileSync(process.env.RENDER_COST_OUT, `${JSON.stringify({ ...result, runs })}\n`);
  return result;
}

it("re-rendering with equal props, selecting, streaming, busy state and the menu stay bounded", async () => {
  // (a) The parent re-renders five times with equal props.
  const same = await scenario("equal-props x5", async () => {
    for (let i = 0; i < 5; i += 1) await draw({ ...props });
  });
  // (b) Selection moves across five visible rows.
  const select = await scenario("selection x5", async () => {
    for (let i = 1; i <= 5; i += 1) await draw({ activeSessionId: `session-${i}` });
  });
  // (c) The newest session streams: its activity time moves ten times.
  const stream = await scenario("stream one session x10", async () => {
    for (let i = 1; i <= 10; i += 1) {
      const [first, ...rest] = props.sessions;
      await draw({
        sessions: [{ ...first, updatedAt: NOW + i, lastActivityAt: NOW + i }, ...rest],
      });
    }
  });
  // (d) One session becomes busy, asks for approval, then goes idle; five cycles.
  const busy = await scenario("busy/approval one session x5", async () => {
    for (let i = 0; i < 5; i += 1) {
      await draw({ busySessionIds: new Set(["session-2"]) });
      await draw({ approvalSessionIds: new Set(["session-2"]) });
      await draw({ busySessionIds: new Set(), approvalSessionIds: new Set() });
    }
  });
  // (e) The context menu of one row opens and closes.
  const menu = await scenario("menu open+close", async () => {
    const card = container.querySelector<HTMLElement>('[data-session-card="session-3"]')!;
    await act(async () =>
      card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
  });

  expect(same.mountedCards).toBeGreaterThan(0);
  expect(same.cards).toBe(0);
  expect(select.commits).toBeGreaterThan(0);
  expect(select.cards).toBeLessThanOrEqual(10);
  expect(stream.commits).toBeGreaterThan(0);
  expect(stream.cards).toBeLessThanOrEqual(10);
  expect(busy.commits).toBeGreaterThan(0);
  expect(busy.cards).toBeLessThanOrEqual(15);
  expect(menu.commits).toBeGreaterThan(0);
  expect(menu.cards).toBeLessThanOrEqual(2);
}, 120_000);
