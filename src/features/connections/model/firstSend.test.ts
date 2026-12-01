import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/public/session";
import type { ResolvedDraft } from "./draftTargetState";
import { checkFirstSend, type DraftGate } from "./firstSend";
import type { Configuration } from "./remoteSessionTypes";

const budget = vi.hoisted(() => ({ blocking: vi.fn(), check: vi.fn() }));
vi.mock("../../usage/public/sendBudgetGate", async (original) => ({
  ...(await original<typeof import("../../usage/public/sendBudgetGate")>()),
  blockingUsageBudgets: budget.blocking,
  checkSendBudgets: budget.check,
}));

const chosen: Configuration = {
  harness: "codex",
  model: "codex:chosen",
  settings: {},
  mode: "supervised",
};
const ready = (patch: Partial<Configuration> = {}): ResolvedDraft => ({
  kind: "ready",
  configuration: { ...chosen, ...patch },
});
const unknown = (kind: "reading" | "failed"): ResolvedDraft => ({ kind, configuration: chosen });
/** An over-limit answer for one account. */
const overLimitOn = (account: string) => async (session: Session) =>
  session.providerAccountId === account ? { exceeded: { label: "Work" } } : {};

let state: ResolvedDraft;
let online: boolean;
let current: boolean;
let wake: () => void;
let gate: DraftGate;

beforeEach(() => {
  vi.useFakeTimers();
  budget.blocking.mockReset().mockReturnValue([]);
  budget.check.mockReset().mockResolvedValue({});
  state = unknown("reading");
  online = true;
  current = true;
  wake = () => {};
  gate = {
    hold: vi.fn(),
    read: () => state,
    online: () => online,
    retry: vi.fn(() => {
      state = unknown("reading");
    }),
    giveUp: vi.fn(),
    changed: (ms) =>
      new Promise((resolve) => {
        wake = resolve;
        if (ms !== undefined) setTimeout(resolve, ms);
      }),
  };
});
afterEach(() => vi.useRealTimers());

const check = (budgets = true) =>
  checkFirstSend({
    draft: gate,
    session: (configuration) =>
      ({
        id: "chat",
        cwd: "/work/shop",
        harness: configuration.harness,
        model: configuration.model,
        providerAccountId: configuration.providerAccountId ?? undefined,
      }) as Session,
    budgets,
    isCurrent: () => current,
  });
const change = async (next: ResolvedDraft) => {
  state = next;
  wake();
  await vi.advanceTimersByTimeAsync(0);
};

it("answers at once when the target is known and no budget applies", () => {
  state = ready({ providerAccountId: "build" });
  expect(check()).toEqual({
    kind: "send",
    configuration: { ...chosen, providerAccountId: "build" },
  });
  expect(gate.hold).toHaveBeenCalledOnce();
});

it("waits for late defaults, then checks the budget of the real account", async () => {
  budget.blocking.mockReturnValue([{}]);
  budget.check.mockImplementation(overLimitOn("build"));
  const result = check();
  expect(budget.blocking).not.toHaveBeenCalled();
  await change(ready({ providerAccountId: "build" }));
  await expect(result).resolves.toMatchObject({ kind: "refused" });
  expect(budget.check).toHaveBeenCalledOnce();
});

it("uses the owner's newest choice when it changes during the budget check", async () => {
  budget.blocking.mockReturnValue([{}]);
  state = ready({ providerAccountId: "build" });
  budget.check.mockImplementationOnce(async () => {
    state = ready({ model: "codex:newer", providerAccountId: "picked" });
    // The account that was replaced is over its limit, which no longer matters.
    return { exceeded: { label: "Work" } };
  });
  await expect(check()).resolves.toMatchObject({
    kind: "send",
    configuration: { model: "codex:newer", providerAccountId: "picked" },
  });
  expect(budget.check).toHaveBeenCalledTimes(2);
});

it("reads the account of a provider the owner picked during the budget check", async () => {
  budget.blocking.mockReturnValueOnce([{}]).mockReturnValueOnce([{}]).mockReturnValue([]);
  state = ready({ providerAccountId: "build" });
  budget.check.mockImplementationOnce(async () => {
    state = unknown("reading");
    return {};
  });
  const result = check();
  await vi.advanceTimersByTimeAsync(0);
  await change(ready({ harness: "claude", providerAccountId: "build-claude" }));
  await expect(result).resolves.toMatchObject({
    kind: "send",
    configuration: { harness: "claude", providerAccountId: "build-claude" },
  });
});

it("never sends with a guessed account when the defaults never arrive", async () => {
  const result = check();
  await vi.advanceTimersByTimeAsync(15_000);
  await expect(result).resolves.toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("account"),
  });
  expect(gate.giveUp).toHaveBeenCalledOnce();
});

it("ends the wait when the defaults arrived but the model catalog never does", async () => {
  const result = check();
  // Every render wakes the send, and none of them may restart its time.
  for (let second = 0; second < 15; second += 1) {
    await vi.advanceTimersByTimeAsync(1_000);
    await change(unknown("reading"));
  }
  await expect(result).resolves.toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("default settings"),
  });
});

it("reads a failed account once more, then says why nothing was sent", async () => {
  state = unknown("failed");
  const result = check();
  await vi.advanceTimersByTimeAsync(0);
  expect(gate.retry).toHaveBeenCalledOnce();
  await change(unknown("failed"));
  await expect(result).resolves.toMatchObject({ kind: "refused" });
  expect(gate.retry).toHaveBeenCalledOnce();

  // Try again after that failure, and this time the machine answers.
  const again = check();
  await vi.advanceTimersByTimeAsync(0);
  await change(ready({ providerAccountId: "build" }));
  await expect(again).resolves.toMatchObject({ kind: "send" });
});

it("waits for the connection without using up the time to read the account", async () => {
  online = false;
  const result = check();
  await vi.advanceTimersByTimeAsync(60_000);
  online = true;
  await change(unknown("reading"));
  await change(ready({ providerAccountId: "build" }));
  await expect(result).resolves.toMatchObject({ kind: "send" });
});

it("has one time limit, also when a new choice has to be read after a budget check", async () => {
  budget.blocking.mockReturnValue([{}]);
  const result = check();
  await vi.advanceTimersByTimeAsync(10_000);
  budget.check.mockImplementationOnce(async () => {
    state = unknown("reading");
    return {};
  });
  await change(ready({ providerAccountId: "build" }));
  await vi.advanceTimersByTimeAsync(5_000);
  await expect(result).resolves.toMatchObject({
    kind: "refused",
    reason: expect.stringContaining("account"),
  });
});

it("sends nothing after a Stop, a newer send or a closed pane", async () => {
  const result = check();
  current = false;
  await change(ready({ providerAccountId: "build" }));
  await expect(result).resolves.toEqual({ kind: "stale" });
});

it("says why a chosen target cannot run, and checks no budget for a saved draft", () => {
  state = { kind: "refused", reason: "Choose another model.", configuration: chosen };
  expect(check()).toEqual({ kind: "refused", reason: "Choose another model." });
  state = ready();
  expect(check(false)).toMatchObject({ kind: "send" });
  expect(budget.blocking).not.toHaveBeenCalled();
});
