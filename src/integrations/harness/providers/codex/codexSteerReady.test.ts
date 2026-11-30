import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureNativeOutputEvent } from "../../core/nativeOutputDelivery.testSupport";
import {
  __codexTestReset,
  cancelCodexTurn,
  clearOnLine,
  codexSteerReady,
  sent,
  writeChild,
  notify,
  parse,
  reply,
  sendCodexTurn,
  startTurn,
  steerCodexTurn,
  stopCodexSession,
  waitFor,
} from "./codexLive.testSupport";

const steer = (text: string) =>
  steerCodexTurn({ sessionId: "s1", cwd: "/repo", model: "codex:gpt-5.4", text });
const methods = () => parse().map((frame) => frame.method);

/** Sends a turn and stops right after `turn/start` is written: the native turn has no id yet. */
async function startTurnWithoutId() {
  const turn = sendCodexTurn({
    sessionId: "s1",
    cwd: "/repo",
    model: "codex:gpt-5.4",
    modelSettings: {},
    runtimeMode: "supervised",
    text: "summarize the changelog",
    attachments: [],
    onEvent: (event) => captureNativeOutputEvent("s1", event),
  });
  await waitFor(() => methods().includes("initialize"), "initialize");
  reply(parse().find((m) => m.method === "initialize")!.id as number, {});
  await waitFor(() => methods().includes("thread/start"), "thread/start");
  reply(parse().find((m) => m.method === "thread/start")!.id as number, {
    thread: { id: "thr_1" },
  });
  await waitFor(() => methods().includes("turn/start"), "turn/start");
  // Boxed: returning the promise itself would make this async function wait for the whole turn.
  return { turn };
}

describe("codex steer readiness", () => {
  beforeEach(() => {
    sent.length = 0;
    clearOnLine();
    writeChild.mockClear();
  });
  afterEach(async () => {
    await stopCodexSession("s1");
    __codexTestReset();
  });

  it("is not ready while the native turn has no id, and ready once it has one", async () => {
    const { turn } = await startTurnWithoutId();
    expect(codexSteerReady("s1")).toBe(false);
    reply(parse().find((m) => m.method === "turn/start")!.id as number, {
      turn: { id: "turn_1", status: "inProgress" },
    });
    notify("turn/started", { turn: { id: "turn_1", status: "inProgress" } });
    expect(codexSteerReady("s1")).toBe(true);
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    await stopCodexSession("s1");
  });

  it("never waits on a session it does not know", () => {
    // The steer itself refuses an unknown session; waiting would only delay that answer.
    expect(codexSteerReady("unknown")).toBe(true);
  });

  it("is ready after Stop, so the steer is refused at once instead of waiting", async () => {
    const { turn } = await startTurnWithoutId();
    expect(codexSteerReady("s1")).toBe(false);
    await cancelCodexTurn("s1");
    await turn.catch(() => undefined);
    expect(codexSteerReady("s1")).toBe(true);
    await stopCodexSession("s1");
  });

  // Guard: this already passed before steerReady existed; it keeps a steer from interrupting a command.
  it("steers a running command with turn/steer only, never an interrupt", async () => {
    const { turn } = await startTurn("s1");
    notify("item/started", {
      threadId: "thr_1",
      turnId: "turn_1",
      item: { id: "cmd_1", type: "commandExecution", command: "sleep 30", status: "inProgress" },
    });
    expect(codexSteerReady("s1")).toBe(true);
    const written = steer("also check the weekday");
    await waitFor(() => methods().includes("turn/steer"), "turn/steer");
    reply(parse().find((m) => m.method === "turn/steer")!.id as number, {});
    await written;
    expect(parse().filter((m) => m.method === "turn/steer")).toHaveLength(1);
    expect(methods()).not.toContain("turn/interrupt");
    notify("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    await turn;
    await stopCodexSession("s1");
  });
});
