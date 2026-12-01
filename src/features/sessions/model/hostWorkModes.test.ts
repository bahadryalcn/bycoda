import { expect, it } from "vitest";
import {
  HOST_OPERATOR_CAPABILITY,
  HOST_ORCHESTRATE_CAPABILITY,
  hostWorkModeReasons,
  hostWorkModeRefusal,
} from "./hostWorkModes";

const both = [HOST_OPERATOR_CAPABILITY, HOST_ORCHESTRATE_CAPABILITY];
const message = { text: "Rebuild the checkout", attachments: false, cards: false };

it("gives a reason only for the mode that the Host lacks", () => {
  expect(hostWorkModeReasons(both)).toEqual({});
  expect(Object.keys(hostWorkModeReasons([HOST_OPERATOR_CAPABILITY]))).toEqual(["orchestrator"]);
  expect(Object.keys(hostWorkModeReasons([]))).toEqual(["operator", "orchestrator"]);
});

it("keeps a message that the Host cannot take", () => {
  const orchestrate = { ...message, intent: "orchestrate" };
  expect(hostWorkModeRefusal(message, [])).toBeUndefined();
  expect(hostWorkModeRefusal({ ...message, intent: "plan" }, [])).toBeUndefined();
  expect(hostWorkModeRefusal(orchestrate, both)).toBeUndefined();
  expect(hostWorkModeRefusal(orchestrate, [])).toMatch(/Orchestrator/);
  expect(hostWorkModeRefusal({ ...orchestrate, attachments: true }, both)).toMatch(/only text/);
  expect(hostWorkModeRefusal({ ...orchestrate, cards: true }, both)).toMatch(/only text/);
});

it("never lets an older Host read /operator as plain text, and never mixes two modes", () => {
  const operator = { ...message, text: "/operator sort the chats" };
  expect(hostWorkModeRefusal(operator, [])).toMatch(/Operator/);
  expect(hostWorkModeRefusal(operator, both)).toBeUndefined();
  for (const intent of ["plan", "orchestrate"])
    expect(hostWorkModeRefusal({ ...operator, intent }, both)).toMatch(/regular message/);
});
