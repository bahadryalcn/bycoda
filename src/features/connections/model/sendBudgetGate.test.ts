import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/public/session";

const check = vi.hoisted(() => vi.fn());
vi.mock("../../usage/public/sendBudgetGate", () => ({
  checkSendBudgets: check,
  blockingUsageBudgets: () => [],
  exceededBudgetMessage: (label: string) => `exceeded:${label}`,
  unverifiedBudgetMessage: (label: string) => `unverified:${label}`,
}));

import {
  getComposerAttachments,
  getComposerDraft,
  setComposerDraft,
  getComposerMcpTags,
  setComposerMcpTags,
} from "../../sessions/public/draftCache";
import { gateSendBudget, keepUnsentAsDraft } from "./sendBudgetGate";

const target = {
  id: "s",
  cwd: "/app",
  harness: "codex",
  model: "gpt",
  modelSettings: {},
  runtimeMode: "supervised",
} as unknown as Session;
const matching = [{ label: "App" }] as never;
const gate = (over: Partial<Parameters<typeof gateSendBudget>[0]> = {}) =>
  gateSendBudget({ target, matching, current: () => target, isCurrent: () => true, ...over });

beforeEach(() => check.mockReset());

it("blocks only when usage is known to be over the limit", async () => {
  check.mockResolvedValue({ exceeded: { label: "App" } });
  expect(await gate()).toEqual({ kind: "blocked", reason: "exceeded:App" });
});

it("warns and sends when usage could not be verified", async () => {
  check.mockResolvedValue({ unverified: { label: "App" } });
  expect(await gate()).toEqual({ kind: "send", warning: "unverified:App" });
  check.mockResolvedValue({});
  expect(await gate()).toEqual({ kind: "send" });
});

it("refuses to send against a session or target that changed during the wait", async () => {
  check.mockResolvedValue({});
  for (const change of [
    { model: "other" },
    { harness: "claude" },
    { cwd: "/elsewhere" },
    { providerAccountId: "work" },
    { runtimeMode: "full" },
    { modelSettings: { effort: "high" } },
    { id: "t" },
  ])
    expect(await gate({ current: () => ({ ...target, ...change }) as Session })).toMatchObject({
      kind: "blocked",
    });
});

it("leaves everything alone once a newer submission or a Stop took over", async () => {
  check.mockResolvedValue({ exceeded: { label: "App" } });
  expect(await gate({ isCurrent: () => false })).toEqual({ kind: "stale" });
});

it("keeps a message whose pane closed as the chat's draft, never over a newer one", () => {
  const file = { id: "f" } as never;
  expect(keepUnsentAsDraft("closed", { text: "hello", attachments: [file] })).toBe(true);
  expect(getComposerDraft("closed")).toBe("hello");
  expect(getComposerAttachments("closed")).toEqual([file]);
  setComposerDraft("newer", "typed since");
  expect(keepUnsentAsDraft("newer", { text: "hello", attachments: [] })).toBe(false);
  expect(getComposerDraft("newer")).toBe("typed since");
  keepUnsentAsDraft("plan", { text: "Build it", attachments: [], planBlockId: "p" });
  expect(getComposerDraft("plan")).toBeUndefined();
});

it("never replaces the connections picked for a newer message", () => {
  const file = { id: "f" } as never;
  const tag = { server: { name: "shop" }, token: "@mcp/shop" } as never;
  setComposerMcpTags("tagged", [tag]);
  expect(keepUnsentAsDraft("tagged", { text: "", attachments: [file] })).toBe(false);
  expect(getComposerMcpTags("tagged")).toEqual([tag]);
  expect(getComposerAttachments("tagged")).toEqual([]);
});
