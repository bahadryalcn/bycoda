import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn<(command: string, args?: unknown) => Promise<unknown>>());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => invoke(command, args),
}));

import { runDesktopLiveTick, type DesktopLivePayload, type DesktopLiveResult } from "./desktopLive";

const clientId = "11111111-1111-4111-8111-111111111111";
const job = { id: "22222222-2222-4222-8222-222222222222", clientId, path: "/work/tree" };

/** Runs a tick that receives `job`, then a second tick that reports the answer to the Host. */
async function answerLease(flushEditors: (path: string) => Promise<void>) {
  const sent: DesktopLivePayload[] = [];
  const results: DesktopLiveResult[] = [
    { removalLease: { jobs: [job], acked: [] } },
    { removalLease: { jobs: [], acked: [job.id] } },
  ];
  const request = async (payload: DesktopLivePayload) => {
    sent.push(payload);
    return results.shift();
  };
  await runDesktopLiveTick({ clientId, request, flushEditors });
  await runDesktopLiveTick({ clientId, request, flushEditors });
  return sent[1]?.removalLeaseReplies?.[0];
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
});

it("hands pending editor text to the Host before it grants a removal lease", async () => {
  const order: string[] = [];
  invoke.mockImplementation(async (command) => void order.push(command));
  const reply = await answerLease(async (path) => void order.push(`flush ${path}`));
  // Only files open in the leased folder can refuse it.
  expect(order).toEqual([`flush ${job.path}`, "desktop_worktree_removal_lease"]);
  // The grant covers terminals only: no claim about editors travels with it.
  expect(reply).toEqual({ id: job.id, granted: true, release: false });
});

it("refuses the lease and never asks the native side when the flush fails", async () => {
  const reply = await answerLease(async () => {
    throw new Error("Host unreachable");
  });
  expect(reply).toEqual({ id: job.id, granted: false, release: false, reason: "editors" });
  expect(invoke).not.toHaveBeenCalled();
});
