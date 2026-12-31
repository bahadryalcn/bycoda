import { expect, it } from "vitest";
import { callReadOnly, effectEvidence, observes, splitToolResult } from "./assistant-turn-evidence";

const call = (action: string, input: Record<string, unknown> = {}, requestId = "r1") => ({
  family: "conversation",
  action,
  input,
  requestId,
});
const workflow = (data: object, more: object = {}) =>
  splitToolResult({ dataJson: JSON.stringify(data), ...more }, "desktop.workflow");

it("takes the image out of a workflow result and reads its JSON report as data", () => {
  const { value, image } = workflow(
    { state: "completed", steps: [] },
    { screenshot: { app: "Notes", mimeType: "image/png", data: "iVBORw0KGgo", width: 10 } },
  );
  expect(image).toBe("iVBORw0KGgo");
  expect(JSON.stringify(value)).not.toContain("iVBORw0KGgo");
  expect(value).toMatchObject({ data: { state: "completed" }, screenshot: { width: 10 } });
});

it("counts a state in the same result only when the call was certain and unrefuted", () => {
  const steps = [{ kind: "click", delivery: "delivered_unverified" }];
  const observation = { app: "Notes", windowId: "w1", accessibilityText: "Shopping" };
  const run = (report: object) =>
    effectEvidence(
      workflow(
        { steps, observation, ...report },
        { screenshot: { mimeType: "image/png", data: "iVBORw0KGgo" } },
      ).value,
      "desktop.workflow",
    );
  expect(run({ state: "completed", verified: true })).toEqual({
    effect: "applied",
    observed: true,
  });
  // The look at the end of a run came after every input in it.
  const ordinary = {
    state: "delivered_unverified",
    verified: false,
    reason: "unverified_step_1",
  };
  expect(run(ordinary)).toEqual({ effect: "applied", observed: true });
  expect(run({ ...ordinary, observation: { unavailable: true } }).observed).toBe(false);
  expect(
    run({
      ...ordinary,
      observation: { unavailable: true },
      steps: [...steps, { kind: "read", delivery: "delivered_verified", text: "56" }],
    }).observed,
  ).toBe(true);
  // An expectation that failed needs a look of its own, also when its input was delivered.
  for (const state of ["stopped", "delivered_unverified"]) {
    const report = { state, verified: false, reason: "expectation_mismatch" };
    expect(run(report)).toEqual({ effect: "applied", observed: false });
  }
  expect(run({ state: "unknown", verified: false })).toEqual({
    effect: "uncertain",
    observed: false,
  });

  const act = (delivery: string, next: object, ok = true) =>
    effectEvidence(
      { operation: { ok, delivery }, next },
      "desktop.act",
      ({ windowId }) => windowId === "w1",
    );
  const next = { snapshotId: "s2", app: "Notes", windowId: "w1", treeJson: "" };
  expect(act("delivered_unverified", next)).toEqual({ effect: "applied", observed: true });
  expect(act("delivered_unverified", { ...next, windowId: "w2" }).observed).toBe(false);
  expect(act("delivered_unverified", { error: "closed" }).observed).toBe(false);
  expect(act("unknown", next)).toEqual({ effect: "uncertain", observed: false });
  expect(act("delivered_unverified", next, false).effect).toBe("uncertain");
});

it("tells an uncertain delivery from one that never happened", () => {
  const result = (delivery: string) =>
    effectEvidence(
      workflow({
        state: "stopped",
        steps: [{ kind: "click", delivery }],
        observation: { unavailable: true },
      }).value,
      "desktop.workflow",
    ).effect;
  expect(result("unknown")).toBe("uncertain");
  expect(result("not_delivered")).toBe("none");
  // A saved workflow reports per step that it was interrupted.
  const replay = workflow({ verified: false, steps: [{ kind: "click", evidence: "stopped" }] });
  expect(effectEvidence(replay.value, "desktop.workflow").effect).toBe("uncertain");
});

it("accepts the saved record or the external server's own answer as the result", () => {
  const seen = (value: object) => effectEvidence(value, "tasks.update").observed;
  expect(seen({ task: { id: "t1", version: 2 } })).toBe(true);
  expect(seen({ operation: { status: "succeeded" } })).toBe(true);
  // A Host call to an external server wraps that answer and marks one that was lost.
  const external = (data: object) =>
    effectEvidence({ untrusted: true, source: "mcp-server", data }, "mcp.tools.call");
  expect(external({ text: "Created", isError: false })).toEqual({
    effect: "applied",
    observed: true,
  });
  expect(external({ text: "Not allowed", isError: true }).observed).toBe(false);
  expect(external({ text: "No reply", isError: true, outcomeUnknown: true }).effect).toBe(
    "uncertain",
  );
  expect(seen({ state: "completed", verified: false })).toBe(false);
  // Each service has its own word for a finished step, but work that goes on or failed is open.
  for (const state of ["resnapshotted", "settled", "cancelled", "published"])
    expect(seen({ state }), state).toBe(true);
  for (const status of ["queued", "running", "stopping", "awaiting_owner", "needs_human", "failed"])
    expect(seen({ operation: { status } }), status).toBe(false);
});

it("accepts only a successful read of the state as an observation", () => {
  expect(callReadOnly(call("desktop.clipboard", { action: "get" }))).toBe(true);
  expect(callReadOnly(call("desktop.clipboard", { action: "set" }))).toBe(false);
  const operate = (...kinds: string[]) =>
    call("desktop.workflow", { action: "operate", steps: kinds.map((kind) => ({ kind })) });
  expect(callReadOnly(operate("wait", "read"))).toBe(true);
  expect(callReadOnly(operate("click", "read"))).toBe(false);
  expect(callReadOnly(call("workspace.operation.status"))).toBe(true);
  expect(observes(call("desktop.snapshot"), { snapshot: {} })).toBe(true);
  expect(observes(operate("read"), workflow({ observation: { unavailable: true } }).value)).toBe(
    false,
  );
  expect(observes(call("desktop.waitFor"), { waitResult: { found: false } })).toBe(false);
  expect(observes(call("tools.describe"), {})).toBe(false);
  expect(observes(call("desktop.act"), {})).toBe(false);
});
