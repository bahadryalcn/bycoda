import { expect, it } from "vitest";
import type { InboxItem } from "./githubTasks";
import { INBOX_CARD_PROMPT_MAX, inboxCardTitle, readInboxAsk, readInboxCard } from "./inboxCard";
import { inboxComposerCard } from "./inboxComposer";

const issue = {
  provider: "jira",
  kind: "jira",
  id: "shop-9",
  identifier: "SHOP-9",
  number: 9,
  title: "Add filters",
  url: "https://shop.example.com/browse/SHOP-9",
  repo: "",
  teamName: "Shop",
  labels: [{ name: "ui", color: "336699" }],
} as unknown as InboxItem;

it("accepts the card of every source", () => {
  for (const [provider, kind] of [
    ["github", "issue"],
    ["gitlab", "issue"],
    ["azuredevops", "issue"],
    ["linear", "linear"],
    ["jira", "jira"],
  ] as const) {
    const card = inboxComposerCard({ ...issue, provider, kind } as InboxItem, "Filter by size");
    expect(readInboxCard(JSON.parse(JSON.stringify(card)))).toEqual(card);
  }
});

it("cuts a long item to what the Host takes and says so", () => {
  const card = inboxComposerCard(
    {
      ...issue,
      title: "T".repeat(5_000),
      url: `https://shop.example.com/${"u".repeat(5_000)}`,
      labels: [{ name: "n".repeat(5_000), color: "336699", extra: true }],
    } as unknown as InboxItem,
    "👩‍💻".repeat(20_000),
  );
  expect(readInboxCard(card)).toEqual(card);
  expect(card.prompt.length).toBeLessThanOrEqual(INBOX_CARD_PROMPT_MAX);
  expect(card.prompt).toMatch(/The rest of this item was left out\./);
  expect(card.url).toBe("");
});

it("refuses damaged, oversized and unexpected fields", () => {
  const card = inboxComposerCard(issue, "Filter by size");
  for (const value of [
    null,
    { ...card, prompt: " " },
    { ...card, prompt: "x".repeat(INBOX_CARD_PROMPT_MAX + 1) },
    { ...card, title: "x\0y" },
    { ...card, provider: "mail" },
    { ...card, token: "fixture" },
  ])
    expect(() => readInboxCard(value)).toThrow(/inbox item/);
  expect(inboxCardTitle(card)).toBe("SHOP-9 Add filters");
});

it("reads the item of a discussion and refuses anything else", () => {
  const ask = {
    key: "jira:shop-9",
    title: "Add filters",
    url: issue.url,
    provider: "jira" as const,
    description: "Filter by size",
  };
  expect(readInboxAsk(ask)).toEqual(ask);
  for (const value of [
    { ...ask, key: "" },
    { ...ask, description: "x".repeat(64_001) },
    { ...ask, auth: "fixture" },
  ])
    expect(() => readInboxAsk(value)).toThrow(/inbox discussion/);
});
