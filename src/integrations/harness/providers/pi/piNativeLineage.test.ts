// @vitest-environment happy-dom
// Isolated fixture: actual Pi JSONL/parser, reducer and persistence admission;
// synthetic Native metadata and SQL ACKs never establish Native/FULL authority.
import { processConstructions } from "../processConstruction.testSupport";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../core/types";
import type { Session } from "../../../../features/sessions/model/session";

const mocks = vi.hoisted(() => ({
  line: null as null | ((line: string) => void),
  invoke: vi.fn(),
  write: vi.fn(),
  spawn: vi.fn(),
}));
const originalCleanups: Array<() => Promise<void>> = [];
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../core/child", () =>
  processConstructions.mock({
    resolvePiBinary: async () => ({ path: "/fixture/pi" }),
    resolveOmpBinary: async () => ({ path: "/fixture/omp" }),
    spawnChild: mocks.spawn,
    killChild: async () => undefined,
    acquireHarnessBridge: async () => () => undefined,
    watchChild: (_id: string, line: (value: string) => void) => {
      mocks.line = line;
    },
    unwatchChild: () => undefined,
    writeChild: (id: string, line: string) => mocks.write(id, line),
  }),
);
beforeEach(() => {
  processConstructions.reset();
  vi.resetModules();
  vi.stubGlobal("crypto", webcrypto);
  mocks.invoke.mockReset();
  mocks.write.mockReset();
  mocks.spawn.mockReset().mockResolvedValue(undefined);
  mocks.line = null;
});
afterEach(async () => {
  const outcomes = await Promise.allSettled(originalCleanups.splice(0).map((close) => close()));
  vi.unstubAllGlobals();
  const failures = outcomes.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failures.length) throw new AggregateError(failures, "Original Pi fixture cleanup failed");
});

async function fixture(
  options: {
    framedSetup?: boolean;
    untrackedState?: boolean;
    flavor?: "pi" | "omp";
    model?: string;
    modelSettings?: Record<string, string>;
    state?: Record<string, unknown>;
    setModelData?: Record<string, unknown>;
    waitForPrompt?: boolean;
    manualSetModel?: boolean;
    manualState?: boolean;
  } = {},
) {
  const output = await import("../../core/nativeOutputDelivery");
  const { nativeOutputStream } = await import("../../core/nativeOutputDelivery.testSupport");
  const pi = await import("./piFamily");
  const { PI_FLAVOR, OMP_FLAVOR } = await import("./piFlavor");
  const flavor = options.flavor === "omp" ? OMP_FLAVOR : PI_FLAVOR;
  const model = await import("../../../../features/sessions/model/sessionsStore");
  const projection = await import("../../../../features/sessions/data/sessionOutputProjection");
  const { applyHarnessEvents } = await import("../../core/apply");
  const sessionId = "pi-native-lineage";
  // Retain the actual module/flavor that issued this fixture's handles. Module
  // reset happens only after all those source-owned stop obligations settle.
  originalCleanups.push(() => pi.stopSession(flavor, sessionId));
  const initial: Session = {
    id: sessionId,
    cwd: "/fixture",
    harness: flavor.id,
    model: options.model ?? `${flavor.id}:default`,
    modelSettings: options.modelSettings ?? {},
    runtimeMode: "supervised",
    title: "Fixture",
    context: { used: 0, window: 100 },
    blocks: [{ id: "user", role: "user", text: "fixture" }],
  };
  model.resetSessionsStore([initial]);
  const deliver = nativeOutputStream(sessionId);
  function frame(record: object) {
    const line = JSON.stringify(record);
    return deliver(line, () => mocks.line!(line));
  }
  mocks.write.mockImplementation(async (_id: string, line: string) => {
    const command = JSON.parse(line);
    if (options.manualState && command.type === "get_state") return;
    if (options.manualSetModel && command.type === "set_model") return;
    const response = {
      type: "response",
      command: command.type,
      id: command.id,
      success: true,
      data:
        command.type === "get_state"
          ? (options.state ?? { sessionId: "provider-fixture" })
          : command.type === "set_model"
            ? (options.setModelData ?? {})
            : command.type === "set_fast_mode"
              ? { enabled: command.enabled }
              : {},
    };
    if (
      options.framedSetup &&
      !(options.untrackedState && command.type === "get_state") &&
      ["get_state", "set_model", "set_thinking_level", "set_fast_mode"].includes(command.type)
    )
      frame(response);
    else mocks.line!(JSON.stringify(response));
  });
  const events: HarnessEvent[] = [];
  function onEvent(event: HarnessEvent) {
    output.captureNativeOutputEvent(sessionId, event);
    events.push(event);
    const before = model.getSessions()[0];
    const next = applyHarnessEvents(before, [event]);
    if (next !== before) model.setSessions([next]);
    output.markNativeOutputEventsApplied(sessionId, [event]);
    projection.recordAppliedSessionOutput(next, [event]);
  }
  const done = pi.sendTurn(flavor, {
    sessionId,
    cwd: initial.cwd,
    model: initial.model,
    modelSettings: initial.modelSettings,
    runtimeMode: "supervised",
    text: "fixture",
    attachments: [],
    onEvent,
  });
  void done.catch(() => undefined);
  if (options.waitForPrompt !== false) {
    await vi.waitFor(() =>
      expect(mocks.write.mock.calls.some(([, line]) => JSON.parse(line).type === "prompt")).toBe(
        true,
      ),
    );
  }
  function fragment(delta: string) {
    return frame({
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta },
    });
  }
  if (options.waitForPrompt !== false)
    frame({
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 0,
        id: "tool",
        toolName: "bash",
      },
    });
  const current = () => model.getSessions()[0];
  async function stop() {
    await pi.cancelTurn(flavor, sessionId);
    await done.catch(() => undefined);
    await pi.stopSession(flavor, sessionId);
  }
  return {
    output,
    pi,
    flavor,
    sessionId,
    projection,
    events,
    onEvent,
    done,
    current,
    frame,
    fragment,
    stop,
  };
}

it.each(["failed", "cancelled"])(
  "retires real startup response ownership on %s startup and refuses late binding",
  async (action) => {
    const f = await fixture({
      framedSetup: true,
      model: "pi:fixture/selected",
      state: { sessionId: "initial-provider", model: { provider: "fixture", id: "initial" } },
      manualSetModel: true,
      waitForPrompt: false,
    });
    try {
      await vi.waitFor(() =>
        expect(
          mocks.write.mock.calls.some(([, line]) => JSON.parse(line).type === "set_model"),
        ).toBe(true),
      );
      expect(f.output.inspectNativeOutputDelivery(f.sessionId).streams[0].pendingCausalWork).toBe(
        1,
      );
      const command = JSON.parse(
        mocks.write.mock.calls.find(([, line]) => JSON.parse(line).type === "set_model")![1],
      );
      const rejected = expect(f.done).rejects.toThrow(
        action === "failed" ? "Model unavailable" : "startup cancelled",
      );
      if (action === "failed")
        f.frame({
          type: "response",
          id: command.id,
          command: "set_model",
          success: false,
          error: "Model unavailable",
        });
      else await f.pi.stopSession(f.flavor, f.sessionId);
      await rejected;
      expect(
        f.events.filter(
          (event) => event.type === "session.started" || event.type === "session.providerBound",
        ),
      ).toHaveLength(0);
      expect(f.output.inspectNativeOutputDelivery(f.sessionId).streams[0].pendingCausalWork).toBe(
        0,
      );
      const previousOutcomes = f.output.inspectNativeOutputDelivery(f.sessionId).streams[0].outcomes
        .length;
      const inspect = f.frame({
        type: "response",
        id: command.id,
        command: "set_model",
        success: true,
        data: { contextWindow: 9999 },
      });
      // A retired source declines new tracking; its ordinary late frame still
      // routes but cannot manufacture another retained original or binding.
      expect(inspect().outcomes).toHaveLength(previousOutcomes);
      expect(inspect().unavailableReason).not.toBeNull();
      expect(inspect().pendingCausalWork).toBe(0);
      expect(
        f.events.filter(
          (event) => event.type === "session.started" || event.type === "session.providerBound",
        ),
      ).toHaveLength(0);
    } finally {
      await f.stop();
    }
  },
);

it("cancels a delivered startup response before its actual consumer and prevents old-client ABA into a replacement", async () => {
  const f = await fixture({ manualState: true, waitForPrompt: false });
  let replacement: Promise<void> | undefined;
  try {
    await vi.waitFor(() =>
      expect(
        mocks.write.mock.calls.filter(([, line]) => JSON.parse(line).type === "get_state"),
      ).toHaveLength(1),
    );
    const oldLine = mocks.line!;
    const oldRequest = JSON.parse(mocks.write.mock.calls[0][1]);
    f.frame({
      type: "response",
      id: oldRequest.id,
      command: "get_state",
      success: true,
      data: { sessionId: "stale-before-consumer" },
    });
    const rejected = expect(f.done).rejects.toThrow("startup cancelled");
    await f.pi.stopSession(f.flavor, f.sessionId);
    await rejected;
    await vi.waitFor(() =>
      expect(f.output.inspectNativeOutputDelivery(f.sessionId).streams[0].pendingCausalWork).toBe(
        0,
      ),
    );
    expect(f.events.filter((event) => event.type === "session.providerBound")).toHaveLength(0);
    replacement = f.pi.sendTurn(f.flavor, {
      sessionId: f.sessionId,
      cwd: "/fixture",
      model: "pi:default",
      runtimeMode: "supervised",
      text: "replacement",
      attachments: [],
      onEvent: f.onEvent,
    });
    void replacement.catch(() => undefined);
    await vi.waitFor(() =>
      expect(
        mocks.write.mock.calls.filter(([, line]) => JSON.parse(line).type === "get_state"),
      ).toHaveLength(2),
    );
    const replacementRequest = JSON.parse(
      mocks.write.mock.calls.filter(([, line]) => JSON.parse(line).type === "get_state")[1][1],
    );
    expect(mocks.line).not.toBe(oldLine);
    // Both PiRpc instances begin at mc_1. A late original is delivered only to
    // its genuine old child callback and cannot satisfy the new client's waiter.
    expect(replacementRequest.id).toBe(oldRequest.id);
    oldLine(
      JSON.stringify({
        type: "response",
        id: oldRequest.id,
        command: "get_state",
        success: true,
        data: { sessionId: "stale-after-replacement" },
      }),
    );
    await Promise.resolve();
    expect(f.events.filter((event) => event.type === "session.providerBound")).toHaveLength(0);
    expect(mocks.spawn.mock.calls[1][2]).not.toContain("stale-before-consumer");
    mocks.line!(
      JSON.stringify({
        type: "response",
        id: replacementRequest.id,
        command: "get_state",
        success: true,
        data: { sessionId: "fresh-provider" },
      }),
    );
    await vi.waitFor(() =>
      expect(f.events.filter((event) => event.type === "session.providerBound")).toEqual([
        { type: "session.providerBound", providerSessionId: "fresh-provider" },
      ]),
    );
  } finally {
    await f.stop();
    await replacement?.catch(() => undefined);
  }
});
