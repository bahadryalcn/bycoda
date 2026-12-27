import { expect, it } from "vitest";
import type { Block, Session } from "./session";
import { agentStarting } from "./agentStarting";

const now = 1_000_000;
const session = (...blocks: Partial<Block>[]) =>
  ({
    id: "s",
    blocks: blocks.map((block, index) => ({ id: `${index}`, text: "", ...block })),
  }) as unknown as Session;
const sent = { role: "user", startedAt: now - 5_000 } as const;

it("holds from sending a message until its first output", () => {
  expect(agentStarting([session(sent)], now)).toBe(true);
  expect(
    agentStarting([session(sent, { role: "system", statusKey: "provider-starting" })], now),
  ).toBe(true);
  expect(agentStarting([session(sent, { role: "assistant" })], now)).toBe(false);
});

it("ends for a finished, unsent or stuck turn", () => {
  expect(agentStarting([session({ ...sent, durationMs: 10 })], now)).toBe(false);
  expect(agentStarting([session({ ...sent, draft: true })], now)).toBe(false);
  expect(agentStarting([session({ ...sent, startedAt: now - 61_000 })], now)).toBe(false);
});
