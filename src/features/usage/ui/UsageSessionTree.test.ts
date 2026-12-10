// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { UsageLedgerSessionRow } from "../../../shared/model/host-contracts/usage-ledger";
import { createUsagePricing } from "../../providers/model/providerUsage";
import { buildSessionTree, emptyUsageFilters } from "../model/usageAnalytics";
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
