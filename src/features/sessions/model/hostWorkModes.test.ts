import { expect, it } from "vitest";
import {
  HOST_OPERATOR_CAPABILITY,
  HOST_ORCHESTRATE_CAPABILITY,
  hostWorkModeReasons,
  hostWorkModeRefusal,
  startsWithCommand,
} from "./hostWorkModes";

const both = [HOST_OPERATOR_CAPABILITY, HOST_ORCHESTRATE_CAPABILITY];

it("keeps an Operator message with cards, but takes the owner's files", () => {
  const message = { text: "/operator sort the chats", attachments: true, cards: false };
  expect(hostWorkModeRefusal(message, both)).toBeUndefined();
  expect(hostWorkModeRefusal({ ...message, cards: true }, both)).toContain("cards or context");
});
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
  const withFile = { ...orchestrate, attachments: true };
  expect(hostWorkModeRefusal(withFile, both)).toMatch(/Update/);
  expect(hostWorkModeRefusal(withFile, [...both, "work.attachments.v1"])).toBeUndefined();
  expect(hostWorkModeRefusal({ ...orchestrate, cards: true }, both)).toMatch(/attached cards/);
  expect(hostWorkModeRefusal({ ...orchestrate, text: " " }, both)).toMatch(/Add a request/);
  for (const text of ["/clear", "/compact", "/task Fix it", "/operator Fix it", "$review"])
    expect(hostWorkModeRefusal({ ...orchestrate, text }, both)).toBeTruthy();
});

it("never sends a saved /orchestrator text as a normal turn", () => {
  const saved = { ...message, text: "/orchestrator Rebuild the checkout" };
  expect(hostWorkModeRefusal(saved, [])).toMatch(/Update/);
  expect(hostWorkModeRefusal(saved, both)).toMatch(/not from a saved draft/);
  expect(hostWorkModeRefusal({ ...saved, text: "Use /orchestrator" }, [])).toBeUndefined();
});

it("tells a command from a path", () => {
  for (const text of ["/review", "  /goal ship it", "$skill now", "/crew:review Check"])
    expect(startsWithCommand(text)).toBe(true);
  for (const text of ["/usr/bin is missing", "Use /review", "$5 off", "/ alone", ""])
    expect(startsWithCommand(text)).toBe(false);
});

it("never lets an older Host read /operator as plain text, and never mixes two modes", () => {
  const operator = { ...message, text: "/operator sort the chats" };
  expect(hostWorkModeRefusal(operator, [])).toMatch(/Operator/);
  expect(hostWorkModeRefusal(operator, both)).toBeUndefined();
  for (const intent of ["plan", "orchestrate"])
    expect(hostWorkModeRefusal({ ...operator, intent }, both)).toMatch(/regular message/);
  for (const text of ["/operator /review", "/operator /goal ship it", "/operator /task Fix it"])
    expect(hostWorkModeRefusal({ ...message, text }, both)).toMatch(/another command/);
});
