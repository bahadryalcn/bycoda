import type { Page } from "@playwright/test";
import type { FixtureConfig } from "./config";
import type { StreamKind } from "./fake-host";
import type { StreamPlan as Plan } from "./replay";

export type Params = {
  seconds: number;
  seed: number;
  effects: FixtureConfig["effects"];
  /** Chat switches in the switch scenario (20 for the real measurement; fewer for smoke runs). */
  switches: number;
};
export type ActContext = {
  page: Page;
  params: Params;
  config: FixtureConfig;
  /** Keystrokes typed or wheel steps sent, for the result. */
  counters: Record<string, number>;
};
export type Scenario = {
  name: string;
  description: string;
  config: (params: Params) => FixtureConfig;
  /** Runs before the measured window (history paging, focusing). */
  prepare?: (context: ActContext) => Promise<void>;
  act: (context: ActContext) => Promise<void>;
  /** The window is the replay itself, whatever `--seconds` says. */
  fixedWindow?: boolean;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export type { StreamKind };

const BLOCKS = 90;
const COMMIT_MS = 25;

function plan(
  params: Params,
  foreground: number[],
  background: number[],
  kind: StreamKind = "prose",
): Plan {
  return {
    kind,
    commits: Math.max(1, Math.round((params.seconds * 1000) / COMMIT_MS)),
    commitIntervalMs: COMMIT_MS,
    deltasPerCommit: 1,
    toolEvery: 150,
    foreground,
    background,
  };
}

function base(params: Params, overrides: Partial<FixtureConfig>): FixtureConfig {
  return {
    seed: params.seed,
    openSessions: 1,
    visible: [0],
    layout: "single",
    transcriptBlocks: BLOCKS,
    sidebarRows: 600,
    catalog: false,
    effects: params.effects,
    ...overrides,
  };
}

/** Runs the replay and the optional interaction loop together, then waits for the last frames. */
async function replayWith(
  context: ActContext,
  interact?: (stillRunning: () => boolean) => Promise<void>,
) {
  const { page } = context;
  await page.evaluate(() => window.__fixture.start());
  let running = true;
  const done = page.evaluate(() => window.__fixture.replayDone()).finally(() => (running = false));
  await Promise.all([done, interact?.(() => running)]);
  // Late commits, the last events and their frames land before the window closes.
  await sleep(1500);
}

const streamAct = (context: ActContext) => replayWith(context);

async function loadWholeHistory(context: ActContext) {
  const { page } = context;
  await page.mouse.move(800, 400);
  let previous = -1;
  let stable = 0;
  for (let step = 0; step < 400 && stable < 4; step++) {
    await page.mouse.wheel(0, -20_000);
    await sleep(120);
    const blocks = await page.evaluate(
      () => window.__fixture.status().snapshots["perf-session-0"]?.blocks ?? 0,
    );
    stable = blocks === previous ? stable + 1 : 0;
    previous = blocks;
  }
  context.counters.historyBlocksLoaded = previous;
}

const SEARCH_QUERY = "product discussion";

async function focusSearch({ page }: ActContext) {
  await page.locator("[data-perf-search] input").first().click();
}

async function typeQuery({ page, counters }: ActContext) {
  for (const char of SEARCH_QUERY) {
    await page.keyboard.type(char, { delay: 0 });
    counters.keystrokes = (counters.keystrokes ?? 0) + 1;
    await sleep(120);
  }
}

export const SCENARIOS: Scenario[] = [
  {
    name: "idle",
    description: "Large sidebar (600 sessions), one open chat, no input, nothing streaming.",
    config: (p) => base(p, {}),
    act: async ({ params }) => sleep(params.seconds * 1000),
  },
  ...[0, 4, 9, 19].map((background): Scenario => ({
    name: `stream-bg${background}`,
    description: `One visible chat streams while ${background} other open chats stream in the Host.`,
    config: (p) =>
      base(p, {
        openSessions: 1 + background,
        stream: plan(
          p,
          [0],
          Array.from({ length: background }, (_, i) => i + 1),
        ),
      }),
    act: streamAct,
  })),
  {
    name: "split4",
    description: "Four visible split panes, all streaming.",
    config: (p) =>
      base(p, {
        openSessions: 4,
        visible: [0, 1, 2, 3],
        layout: "grid",
        stream: plan(p, [0, 1, 2, 3], []),
      }),
    act: streamAct,
  },
  ...[2000, 10000].map((blocks): Scenario => ({
    name: `long${blocks}`,
    description: `A ${blocks}-block transcript opens (tail window), then one chat streams.`,
    config: (p) => base(p, { transcriptBlocks: blocks, stream: plan(p, [0], []) }),
    act: streamAct,
  })),
  {
    name: "switch20",
    description: "Switch between six open chats 20 times with real clicks on the title-bar tabs.",
    config: (p) => base(p, { openSessions: 6 }),
    act: async (context) => {
      const { page, counters, params } = context;
      // A fixed order, no randomness: 1,2,3,4,5,0,1,... then settle.
      for (let step = 0; step < params.switches; step++) {
        const target = (step + 1) % 6;
        await page.locator(`[data-title-tab-id="perf-session-${target}"] button`).first().click();
        counters.switches = (counters.switches ?? 0) + 1;
        await sleep(400);
      }
      await sleep(1000);
    },
    fixedWindow: true,
  },
  {
    name: "scroll10000",
    description:
      "A 10,000-block transcript (all history paged in) scrolls with the wheel while it streams.",
    config: (p) => base(p, { transcriptBlocks: 10000, stream: plan(p, [0], []) }),
    prepare: loadWholeHistory,
    act: async (context) => {
      const { page, counters } = context;
      await page.mouse.move(800, 400);
      let direction = 1;
      await replayWith(context, async (running) => {
        while (running()) {
          await page.mouse.wheel(0, direction * 600);
          counters.wheelSteps = (counters.wheelSteps ?? 0) + 1;
          if (counters.wheelSteps % 40 === 0) direction = -direction;
          await sleep(30);
        }
      });
    },
  },
  {
    name: "typing",
    description: "Typing in the composer (100 ms per key) while the chat streams.",
    config: (p) => base(p, { stream: plan(p, [0], []) }),
    prepare: async ({ page }) => {
      await page.locator("[data-composer-box] textarea").first().click();
    },
    act: async (context) => {
      const { page, counters } = context;
      const text = "The quick brown fox jumps over the lazy dog, again and again. ";
      await replayWith(context, async (running) => {
        let index = 0;
        while (running()) {
          await page.keyboard.type(text[index++ % text.length]!, { delay: 0 });
          counters.keystrokes = (counters.keystrokes ?? 0) + 1;
          await sleep(100);
        }
      });
    },
  },
  ...[600, 10000].map((rows): Scenario => ({
    name: `sidebar${rows}`,
    description: `Sidebar and catalog poller with ${rows} Host sessions while one chat streams.`,
    config: (p) => base(p, { sidebarRows: rows, catalog: true, stream: plan(p, [0], []) }),
    act: streamAct,
  })),
  {
    name: "markdown-code",
    description: "Fenced code blocks arrive as a stream.",
    config: (p) => base(p, { stream: plan(p, [0], [], "code") }),
    act: streamAct,
  },
  {
    name: "markdown-table",
    description: "Markdown tables arrive as a stream.",
    config: (p) => base(p, { stream: plan(p, [0], [], "table") }),
    act: streamAct,
  },
  {
    name: "search-idle",
    description:
      "The real search page: type a query (120 ms per key) with nothing streaming; five chats hold transcripts.",
    config: (p) => base(p, { openSessions: 5, search: true }),
    prepare: focusSearch,
    act: async (context) => {
      await typeQuery(context);
      await sleep(1500);
    },
    fixedWindow: true,
  },
  {
    name: "search-stream",
    description:
      "The real search page: type and clear a query repeatedly while one chat streams under it.",
    config: (p) => base(p, { openSessions: 5, search: true, stream: plan(p, [0], []) }),
    prepare: focusSearch,
    act: async (context) => {
      await replayWith(context, async (running) => {
        while (running()) {
          await typeQuery(context);
          await sleep(300);
          await context.page.keyboard.press("Control+A");
          await context.page.keyboard.press("Backspace");
          await sleep(300);
        }
      });
    },
  },
  {
    name: "burst2000",
    description: "A burst of 2,000 deltas in 2 s (500 Host commits of 4 deltas, 4 ms apart).",
    config: (p) =>
      base(p, {
        stream: {
          ...plan(p, [0], []),
          commits: 500,
          commitIntervalMs: 4,
          deltasPerCommit: 4,
          toolEvery: 0,
        },
      }),
    act: streamAct,
    fixedWindow: true,
  },
];

/** Scenarios that cannot be measured honestly; none are left, the list stays for `--list`. */
export const MISSING: Record<string, string> = {};
