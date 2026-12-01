import { expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { SessionSummarySchema } from "../../src/shared/model/host-contracts/session-reads";
import { readInboxAsk } from "../../src/features/inbox/public/inboxCard";
import { newSession } from "../../src/features/sessions/model/session";
import { summary } from "../store";
import { readLinkedWorkItem } from "./linked-work-item";

const item = {
  kind: "issue" as const,
  repo: "acme/shop",
  number: 42,
  url: "https://github.com/acme/shop/issues/42",
};

it("takes a link only when its parts match its URL", () => {
  expect(readLinkedWorkItem(item)).toEqual(item);
  for (const wrong of [
    { ...item, number: 43 },
    { ...item, repo: "acme/other" },
    { ...item, kind: "pr" },
    { ...item, url: `${item.url}?tab=1` },
    { ...item, url: "https://example.test/acme/shop/issues/42" },
    { ...item, extra: true },
    null,
  ])
    expect(() => readLinkedWorkItem(wrong)).toThrow("Invalid linked work item");
});

it("marks an inbox discussion in its summary and keeps its text out", () => {
  const inboxAsk = {
    key: "github:acme/shop#42",
    title: "Shop filters",
    url: item.url,
    provider: "github" as const,
    description: "Private details",
  };
  const host = (session: Partial<HostSession["session"]>): HostSession => ({
    projectId: "p",
    revision: 1,
    status: "idle",
    updatedAt: 1,
    session: { ...newSession("codex", "/shop"), ...session },
  });
  const ask = summary(host({ inboxAsk }));
  expect(ask.inboxAsk).toBe(inboxAsk.key);
  for (const text of [inboxAsk.title, inboxAsk.url, inboxAsk.description])
    expect(JSON.stringify(ask)).not.toContain(text);
  expect(SessionSummarySchema.shape.inboxAsk.parse(ask.inboxAsk)).toBe(inboxAsk.key);
  // Every key the Host takes fits in a row.
  const longest = readInboxAsk({ ...inboxAsk, key: "k".repeat(4_096) }).key;
  expect(SessionSummarySchema.shape.inboxAsk.parse(longest)).toBe(longest);
  expect(summary(host({}))).not.toHaveProperty("inboxAsk");
});
