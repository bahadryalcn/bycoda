import { expect, it } from "vitest";
import { sessionLastActivity, summary } from "./store";
import type { HostSession } from "../src/features/connections/model/protocol";
import type { Block } from "../src/features/sessions/model/session";

const host = (blocks: Partial<Block>[], over: Partial<HostSession> = {}): HostSession =>
  ({
    projectId: "p",
    revision: 1,
    status: "idle",
    updatedAt: 10_000,
    session: { id: "s", cwd: "/w", harness: "claude", model: "", title: "t", blocks },
    ...over,
  }) as unknown as HostSession;

it("dates a finished conversation by its last turn's end, not a later metadata save", () => {
  const value = host([
    { id: "u1", role: "user", text: "a", startedAt: 1_000, durationMs: 500 },
    { id: "a1", role: "assistant", text: "b" },
    { id: "u2", role: "user", text: "c", startedAt: 3_000, durationMs: 2_000 },
    ...Array.from({ length: 40 }, (_, index) => ({ id: `t${index}`, role: "tool" as const })),
    { id: "d", role: "user", text: "unsent", startedAt: 9_000, draft: true },
  ]);
  expect(sessionLastActivity(value)).toBe(5_000);
  expect(summary(value).lastActivityAt).toBe(5_000);
});

it("keeps a running turn, run activity and untimed history at their latest known time", () => {
  const timed = [{ id: "u", role: "user" as const, text: "a", startedAt: 1_000 }];
  expect(sessionLastActivity(host(timed, { status: "running" }))).toBe(10_000);
  expect(
    sessionLastActivity(
      host([{ ...timed[0], durationMs: 100 }], {
        runActivity: { runId: "r", lastActivityAt: 7_000 },
      }),
    ),
  ).toBe(7_000);
  expect(sessionLastActivity(host([{ id: "u", role: "user", text: "old" }]))).toBe(10_000);
  expect(sessionLastActivity(host([]))).toBe(10_000);
  // Never later than the record's own update stamp.
  expect(sessionLastActivity(host([{ ...timed[0], durationMs: 50_000 }]))).toBe(10_000);
});
