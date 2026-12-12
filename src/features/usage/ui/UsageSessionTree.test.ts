// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { UsageLedgerSessionRow } from "../../../shared/model/host-contracts/usage-ledger";
import { createUsagePricing } from "../../providers/model/providerUsage";
import { buildSessionTree, emptyUsageFilters } from "../model/usageAnalytics";
import { TOP_SESSION_LIMIT, sessionAccountParts } from "../model/recordedSessionRows";
import { UsageSessionTree } from "./UsageSessionTree";
import { ContributorBreakdown } from "./UsageVisualizations";

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  vi.unstubAllGlobals();
});

const session = (overrides: Partial<UsageLedgerSessionRow>): UsageLedgerSessionRow => ({
  sessionId: "root",
  parentSessionId: null,
  title: "claude · Main session",
  project: "/work/app",
  provider: "claude",
  accountId: "corp",
  accountLabel: "Corp",
  accountKind: "work",
  actorKind: "main",
  subagentLabel: null,
  model: "unknown-model",
  turns: 1,
  timedTurns: 1,
  meteredTurns: 1,
  durationMs: 60_000,
  input: 100,
  output: 10,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  startedAt: 1_000,
  lastActivityAt: 61_000,
  ...overrides,
});

it("uses the project and a short identifier for raw CLI session names", () => {
  const title = "rollout-2026-10-20T13-25-03-01a1f87c-58b3-bdbc-8a34-6a65d2761c2b";
  const nodes = buildSessionTree(
    [session({ title })],
    emptyUsageFilters(),
    createUsagePricing([]),
    () => null,
  );
  const html = renderToStaticMarkup(createElement(UsageSessionTree, { nodes, metric: "cost" }));
  expect(html).toContain("app · 761c2b");
  expect(html).toContain(title);
});
const tree = () =>
  buildSessionTree(
    [
      session({}),
      session({
        sessionId: "child",
        parentSessionId: "root",
        actorKind: "delegated",
        subagentLabel: "Review diffs",
        durationMs: 30_000,
      }),
    ],
    emptyUsageFilters(),
    createUsagePricing([]),
    () => null,
  );

it("expands a parent session to its subagents and collapses it again", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(createElement(UsageSessionTree, { nodes: tree(), metric: "duration" })),
  );
  const items = () => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  expect(items()).toHaveLength(1);
  const parent = items()[0]!;
  expect(parent.getAttribute("aria-expanded")).toBe("false");
  expect(parent.textContent).toContain("Main session");
  expect(parent.textContent).toContain("1 subagent");
  expect(parent.textContent).toContain("Work");
  await act(async () => parent.click());
  expect(items()).toHaveLength(2);
  expect(items()[0]!.getAttribute("aria-expanded")).toBe("true");
  expect(items()[1]!.textContent).toContain("Review diffs");
  expect(items()[1]!.textContent).toContain("Delegated");
  expect(items()[1]!.getAttribute("aria-level")).toBe("2");
  await act(async () => items()[0]!.click());
  expect(items()).toHaveLength(1);
});

const mount = async (nodes: ReturnType<typeof tree>, metric: "duration" | "cost" = "duration") => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () => root.render(createElement(UsageSessionTree, { nodes, metric })));
  return host;
};

const treeOf = (rows: UsageLedgerSessionRow[]) =>
  buildSessionTree(rows, emptyUsageFilters(), createUsagePricing([]), () => null);

it("shows only the 50 heaviest top-level sessions, heaviest first", async () => {
  const rows = Array.from({ length: 60 }, (_, index) =>
    session({
      sessionId: `s${index}`,
      title: `claude · Session ${index}`,
      durationMs: (index + 1) * 60_000,
    }),
  );
  const host = await mount(treeOf(rows));
  const items = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  expect(items).toHaveLength(TOP_SESSION_LIMIT);
  expect(items[0]!.textContent).toContain("Session 59");
  expect(items.at(-1)!.textContent).toContain("Session 10");
  expect(host.textContent).not.toContain("Show");
  expect(host.textContent).toContain("Top 50");
});

it("keeps raw account ids and repeated kinds out of the row", async () => {
  const host = await mount(
    treeOf([
      session({
        sessionId: "raw",
        accountId: "account-ee4f0373-d06c-406a-9eb3-135f7a1c2b4d",
        accountLabel: "account-ee4f0373-d06c-406a-9eb3-135f7a1c2b4d",
        accountKind: "personal",
        title: "claude · Alpha",
      }),
      session({
        sessionId: "dup",
        accountLabel: "Personal",
        accountKind: "personal",
        title: "claude · Beta",
      }),
    ]),
  );
  const text = host.textContent ?? "";
  expect(text).not.toContain("account-ee4f");
  // An account named "Personal" shows once; the default kind adds no second "Personal".
  expect(text.match(/Personal/g)).toHaveLength(1);
  // A main session carries no role label.
  expect(text).not.toContain("Main");
  expect(
    sessionAccountParts({ accountLabel: "Work", accountKind: "work", accountKindLabel: "Work" }),
  ).toEqual({ account: "Work", kind: null });
});

it("states the subagent role and count quietly, as unwrapped muted text", async () => {
  const host = await mount(tree());
  const parent = host.querySelector<HTMLElement>('[role="treeitem"]')!;
  expect(parent.querySelectorAll("[data-tone='muted']").length).toBeGreaterThan(0);
  expect(parent.querySelector("[data-truncate]")).not.toBeNull();
  expect(parent.textContent).toContain("1 subagent");
  await act(async () => parent.click());
  const child = host.querySelectorAll<HTMLElement>('[role="treeitem"]')[1]!;
  expect(child.textContent).toContain("Delegated");
  expect(child.textContent).not.toContain("subagent");
});

it("lists the leading provider accounts with their values and counts the rest", () => {
  const markup = renderToStaticMarkup(
    createElement(ContributorBreakdown, {
      metric: "tokens",
      limit: 2,
      contributors: [
        { key: "claude:work", provider: "claude", label: "Work", value: 10 },
        { key: "codex:default", provider: "codex", label: "Default account", value: 30 },
        { key: "grok:default", provider: "grok", label: "Default account", value: 5 },
        { key: "pi:default", provider: "pi", label: "Idle", value: 0 },
      ],
    }),
  );
  expect(markup.indexOf("Codex")).toBeLessThan(markup.indexOf("Work"));
  expect(markup).not.toContain("Grok");
  expect(markup).not.toContain("Idle");
  expect(markup).toContain("+1");
});
