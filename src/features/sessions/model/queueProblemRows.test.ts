import { expect, it } from "vitest";
import { queueProblemRows } from "./queueProblemRows";

const author = { kind: "delegation", runId: "r", title: "Child", reason: "completion" } as const;
const notice = { id: "n", author };
const owner = { id: "o" };

it("lists no waiting subagent result", () => {
  expect(queueProblemRows([notice, owner], {})).toEqual([owner]);
  expect(queueProblemRows([notice], {})).toEqual([]);
});

it("lists a result with its own delivery problem and keeps the owner's rows", () => {
  expect(queueProblemRows([{ ...notice, deliveryUnknown: true }, owner], {})).toHaveLength(2);
  expect(queueProblemRows([notice, owner], { deliveryProblem: "n" })).toEqual([notice, owner]);
});

it("lists a head result that holds back the owner's message, not one further back or alone", () => {
  // A turn that failed or was cut short holds the queue; a lone result is still only waiting.
  expect(queueProblemRows([notice], { holdDetail: "This turn was interrupted." })).toEqual([]);
  expect(queueProblemRows([notice, owner], { holdDetail: "refused" })).toEqual([notice, owner]);
  expect(queueProblemRows([owner, notice], { holdDetail: "refused" })).toEqual([owner]);
});
