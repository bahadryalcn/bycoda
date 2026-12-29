import type { SocialClient } from "./socialClient";
import type { SocialSnapshot } from "./social";

const PAGE = 100;

/**
 * The rules section with every reply rule. The Host answers with one page of the newest rules over
 * all accounts, so filtering or counting that page would leave out older rules that are still on.
 * The newest jobs come with the first page.
 */
export async function readRulesSection(
  client: Pick<SocialClient, "sectionSnapshot">,
): Promise<SocialSnapshot> {
  const read = async (offset: number) => {
    const { snapshot } = await client.sectionSnapshot({
      section: "rules",
      limit: PAGE,
      ...(offset ? { offsets: { rules: offset } } : {}),
    });
    if (!snapshot) throw new Error("The Host did not return the rules.");
    return snapshot;
  };
  const first = await read(0);
  // A rule made while the pages are read moves the others, so the same one can come twice.
  const rules = new Map(first.rules.map((rule) => [rule.id, rule]));
  const total = first.pages?.rules?.total ?? 0;
  for (let offset = PAGE; offset < total; offset += PAGE)
    for (const rule of (await read(offset)).rules) rules.set(rule.id, rule);
  return { ...first, rules: [...rules.values()] };
}
