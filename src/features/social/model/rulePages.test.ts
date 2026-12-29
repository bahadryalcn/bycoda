import { expect, it } from "vitest";
import { readRulesSection } from "./rulePages";
import type { SocialSnapshot, SocialWorkspaceQuery } from "./social";

/** A Host with this many rules, which answers with one page at a time. */
function host(count: number) {
  const rules = Array.from({ length: count }, (_, index) => ({ id: `r${index}` }));
  const reads: SocialWorkspaceQuery[] = [];
  const sectionSnapshot = async (query: SocialWorkspaceQuery = {}) => {
    reads.push(query);
    const offset = query.offsets?.rules ?? 0;
    const limit = query.limit ?? 50;
    // A rule made after the first page pushes every other one down by one.
    const held = reads.length > 1 ? [{ id: "new" }, ...rules] : rules;
    return {
      snapshot: {
        rules: held.slice(offset, offset + limit),
        pages: { rules: { offset, limit, total: held.length } },
      } as unknown as SocialSnapshot,
    };
  };
  return { client: { sectionSnapshot } as never, reads };
}

it("reads every rule once, also when a new one moves the pages", async () => {
  const { client, reads } = host(230);
  const { rules } = await readRulesSection(client);
  expect(new Set(rules.map((rule) => rule.id)).size).toBe(rules.length);
  expect(rules.map((rule) => rule.id)).toContain("r228");
  expect(reads).toHaveLength(3);
});
