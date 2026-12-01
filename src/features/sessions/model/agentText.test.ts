import { expect, it } from "vitest";
import { writtenByAgent } from "./agentText";

it("knows text the owner did not write by its author or by the Host's mark", () => {
  expect(writtenByAgent({})).toBe(false);
  expect(writtenByAgent({ agentText: true })).toBe(true);
  expect(
    writtenByAgent({
      author: { kind: "delegation", runId: "r", title: "Child", reason: "completion" },
    }),
  ).toBe(true);
});
