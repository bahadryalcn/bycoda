// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  HostNarrationDedupe,
  settleHostNarration,
  type VoiceUpdate,
} from "../../model/voiceWorkAnnouncements";
import {
  VoiceWorkLedger,
  type VoiceWorkEntry,
  type VoiceWorkStorage,
} from "../../model/voiceWorkLedger";
import { useVoiceWorkAnnouncements } from "./useVoiceWorkAnnouncements";

let root: Root;
let container: HTMLDivElement;
let announce: ((update: VoiceUpdate) => void) | undefined;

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

function memoryLedger() {
  let saved: VoiceWorkEntry[] = [];
  const storage: VoiceWorkStorage = {
    load: () => saved,
    save: (entries) => {
      saved = [...entries];
    },
  };
  return new VoiceWorkLedger({ storage });
}

type Props = Parameters<typeof useVoiceWorkAnnouncements>[0];
function Probe(props: Props) {
  announce = useVoiceWorkAnnouncements(props);
  return null;
}

function started(ledger: VoiceWorkLedger, tool = "app_tool_call") {
  const id = ledger.start({
    tool,
    action: tool === "app_tool_call" ? "workspace.sessions.create" : undefined,
    args: { prompt: "build", submit: true },
    request: "build a game",
  })!;
  ledger.settle(id, { status: "accepted", sessionId: "s1", title: "Snake game" });
}

it("announces actual starts and resumptions once, applying changed preferences before speaking", async () => {
  const ledger = memoryLedger();
  started(ledger);
  const deliver = vi.fn((_update: VoiceUpdate) => true);
  const render = async (busy: boolean, waiting = false, open = true, muted = "") =>
    act(async () =>
      root.render(
        createElement(Probe, {
          ledger,
          sessions: [{ id: "s1", busy }],
          jobs: [],
          open,
          deliver,
          status: () => ({ failed: false, needsInput: waiting }),
          speakUpdate: (event) => event !== muted,
        }),
      ),
    );
  await render(false);
  expect(deliver).not.toHaveBeenCalled();
  await render(true);
  await render(true);
  await render(false, true);
  await render(true);
  await render(false, false, false);
  await render(false, false, true, "completed");
  expect(deliver.mock.calls.map(([u]) => u.event)).toEqual(["started", "attention", "progress"]);
});

it("announces finished work once the gate opens, on the client that is live then", async () => {
  const ledger = memoryLedger();
  started(ledger);
  const deliver = vi.fn((_update: VoiceUpdate) => true);
  const render = (props: Partial<Props>) =>
    act(async () =>
      root.render(
        createElement(Probe, {
          ledger,
          sessions: [{ id: "s1", busy: true }],
          jobs: [],
          open: false,
          deliver,
          ...props,
        }),
      ),
    );
  await render({});
  await render({ sessions: [{ id: "s1", busy: false }] });
  expect(deliver).not.toHaveBeenCalled();
  expect(ledger.entries()[0]?.progress).toBe("finished");
  await render({ sessions: [{ id: "s1", busy: false }], open: true });
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver.mock.calls[0]?.[0]).toMatchObject({ id: expect.stringContaining(":finished") });
  expect(deliver.mock.calls[0]?.[0].data).toContain("Snake game");
});

it("keeps an update no client could take and delivers it when the gate reopens", async () => {
  const ledger = memoryLedger();
  const deliver = vi.fn((_update: VoiceUpdate) => false);
  const props = { ledger, sessions: [], jobs: [], deliver };
  await act(async () => root.render(createElement(Probe, { ...props, open: true })));
  await act(async () => announce?.({ id: "u1", data: "data", speech: "speech" }));
  expect(deliver).toHaveBeenCalledOnce();
  deliver.mockReturnValue(true);
  await act(async () => root.render(createElement(Probe, { ...props, open: false })));
  await act(async () => root.render(createElement(Probe, { ...props, open: true })));
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls[1]?.[0]).toMatchObject({ id: "u1" });
});

it("skips entries another announcer reports", async () => {
  const ledger = memoryLedger();
  started(ledger, "submit_work");
  const deliver = vi.fn((_update: VoiceUpdate) => true);
  const props = {
    ledger,
    jobs: [],
    open: true,
    deliver,
    skip: (entry: VoiceWorkEntry) => entry.tool === "submit_work",
  };
  await act(async () =>
    root.render(createElement(Probe, { ...props, sessions: [{ id: "s1", busy: true }] })),
  );
  await act(async () =>
    root.render(createElement(Probe, { ...props, sessions: [{ id: "s1", busy: false }] })),
  );
  expect(ledger.entries()[0]?.progress).toBe("finished");
  expect(deliver).not.toHaveBeenCalled();
});

it.each([
  { status: "done", locked: false, expected: ["manual", "finished"] },
  { status: "running", locked: false, expected: ["manual"] },
  { status: "waiting", locked: true, expected: ["manual"] },
  { status: "waiting", locked: false, expected: ["waiting", "manual"] },
])(
  "rechecks queued work at delivery ($status, locked=$locked)",
  async ({ status, locked, expected }) => {
    const ledger = memoryLedger();
    const projectPath = "/project";
    const id = ledger.start({ tool: "give_jobs", request: "Run the job", args: {}, projectPath })!;
    ledger.settle(id, { jobIds: ["job"] });
    const deliver = vi.fn((_update: VoiceUpdate) => true);
    const render = (jobStatus: string, open: boolean, projectLocked: boolean) =>
      act(async () =>
        root.render(
          createElement(Probe, {
            ledger,
            sessions: [],
            jobs: [{ id: "job", status: jobStatus }],
            open,
            deliver,
            skip: (entry) => projectLocked && entry.projectPath === projectPath,
          }),
        ),
      );
    await render("waiting", false, false);
    await act(async () => {
      const manual = { id: "manual", data: "manual", speech: "manual" };
      announce?.(manual);
      announce?.(manual);
    });
    expect(deliver).not.toHaveBeenCalled();
    await render(status, true, locked);
    expect(deliver.mock.calls.map(([update]) => update.id)).toEqual(
      expected.map((outcome) => (outcome === "manual" ? outcome : `${id}:${outcome}`)),
    );
  },
);

it("announces a failed session as failed and a waiting session as needing the owner", async () => {
  const ledger = memoryLedger();
  started(ledger);
  const deliver = vi.fn((_update: VoiceUpdate) => true);
  const base = { ledger, jobs: [], open: true, deliver };
  const status = (session: { id: string; failed?: boolean; needsInput?: boolean }) => ({
    failed: session.failed === true,
    needsInput: session.needsInput === true,
  });
  const render = (sessions: Props["sessions"]) =>
    act(async () => root.render(createElement(Probe, { ...base, status, sessions })));
  await render([{ id: "s1", busy: true }]);
  await render([{ id: "s1", busy: true, needsInput: true } as never]);
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver.mock.calls[0]?.[0].speech).toMatch(/^Needs your input:/u);
  await render([{ id: "s1", busy: false, failed: true } as never]);
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls[1]?.[0].speech).toMatch(/^Failed:/u);
  expect(deliver.mock.calls[1]?.[0].data).not.toContain("finished");
});

async function failedWithHostOutcome(outcome: "played" | "unplayed") {
  const ledger = memoryLedger();
  started(ledger);
  const dedupe = new HostNarrationDedupe();
  settleHostNarration(dedupe, "notification:tracked:session:s1:failed:t1", outcome);
  const speak = vi.fn((_update: VoiceUpdate) => true);
  // The companion's deliver: stay quiet when the Host already played the same session state.
  const deliver = (update: VoiceUpdate) => dedupe.hostCovers(update.keys) || speak(update);
  const props = {
    ledger,
    jobs: [],
    open: true,
    deliver,
    status: () => ({ failed: true, needsInput: false }),
  };
  await act(async () =>
    root.render(createElement(Probe, { ...props, sessions: [{ id: "s1", busy: true }] })),
  );
  await act(async () =>
    root.render(createElement(Probe, { ...props, sessions: [{ id: "s1", busy: false }] })),
  );
  return speak;
}

it("stays quiet for a failure the Host already played", async () => {
  expect(await failedWithHostOutcome("played")).not.toHaveBeenCalled();
});

it("returns a stalled live session to working when it writes a new block", async () => {
  const ledger = memoryLedger();
  started(ledger);
  const { newSession } = await import("../../../sessions/model/session");
  const live = (blocks: { id: string; text: string }[]) => ({
    ...newSession(),
    id: "s1",
    busy: true,
    blocks: blocks.map((block) => ({ ...block, role: "assistant" as const })),
  });
  const props = { ledger, jobs: [], open: false, deliver: () => true };
  const render = (session: ReturnType<typeof live>) =>
    act(async () => root.render(createElement(Probe, { ...props, sessions: [session] })));
  const first = live([{ id: "b1", text: "working on it" }]);
  await render(first);
  expect(ledger.entries()[0]!.progress).toBe("working");
  ledger.markStalled("s1");
  await render({ ...first });
  expect(ledger.entries()[0]!.progress).toBe("stalled");
  await render(
    live([
      { id: "b1", text: "working on it" },
      { id: "b2", text: "next step" },
    ]),
  );
  expect(ledger.entries()[0]!.progress).toBe("working");
});

it("still announces a failure when the Host claim was aborted or failed to play", async () => {
  const speak = await failedWithHostOutcome("unplayed");
  expect(speak).toHaveBeenCalledOnce();
  expect(speak.mock.calls[0]?.[0].speech).toMatch(/^Failed:/u);
});
