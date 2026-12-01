import { expect, it } from "vitest";
import { encodeAdvisor, encodeSubagents } from "../../../shared/model/host-contracts/delegation";
import { keepHelperAccountsOpen } from "./helperAccounts";

const ref = (model: string, account?: string) => ({
  harness: "codex" as const,
  model: `codex:${model}`,
  ...(account ? { providerAccountId: account } : {}),
});

it("keeps the other subagents open when the owner changes one", () => {
  const saved = { crossSubagents: encodeSubagents([ref("one"), ref("two")])! };
  const shown = { crossSubagents: encodeSubagents([ref("one", "work"), ref("two", "work")])! };
  const change = (next: ReturnType<typeof ref>[]) =>
    keepHelperAccountsOpen({
      saved,
      shown,
      next: { crossSubagents: encodeSubagents(next)! },
      harness: "codex",
    }).crossSubagents;
  expect(change([ref("one", "work"), ref("two", "work"), ref("three", "main")])).toBe(
    encodeSubagents([ref("one"), ref("two"), ref("three", "main")]),
  );
  expect(change([ref("two", "work")])).toBe(encodeSubagents([ref("two")]));
  // Another account for the same model is a choice, and so is a new row without one.
  expect(change([ref("one", "main"), ref("three")])).toBe(
    encodeSubagents([ref("one", "main"), ref("three", "default")]),
  );
});

it("saves a filled-in advisor account only when the owner picks it again", () => {
  const input = {
    saved: { crossAdvisor: encodeAdvisor(ref("one"))! },
    shown: { crossAdvisor: encodeAdvisor(ref("one", "work"))! },
    next: { crossAdvisor: encodeAdvisor(ref("one", "work"))! },
    harness: "codex",
  };
  expect(keepHelperAccountsOpen(input)).toEqual(input.saved);
  expect(keepHelperAccountsOpen({ ...input, repicked: "effort" })).toEqual(input.saved);
  expect(keepHelperAccountsOpen({ ...input, repicked: "crossAdvisor" })).toEqual(input.shown);
});
