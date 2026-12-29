import { describe, expect, it } from "vitest";
import { nextProgramPost, type ProgramDetail, type ProgramTarget } from "./socialProgram";

const NOW = 1_000_000_000;
const HOUR = 3_600_000;
const target = (status: ProgramTarget["status"], jobId?: string) => ({ status, jobId });
const post = (hours: number, targets: ReturnType<typeof target>[], programRevision = 2) => ({
  programRevision,
  scheduledAt: NOW + hours * HOUR,
  targets,
});
/** Ten posts in all; the Host has planned six and its cursor stands behind them. */
const next = (occurrences: ReturnType<typeof post>[], program = {}) => {
  const at = nextProgramPost(
    {
      program: {
        revision: 2,
        totalPosts: 10,
        nextSequence: 6,
        nextAt: NOW + 90 * HOUR,
        ...program,
      },
      occurrences,
    } as unknown as Pick<ProgramDetail, "program" | "occurrences">,
    NOW,
  );
  return at === undefined ? undefined : (at - NOW) / HOUR;
};

describe("nextProgramPost", () => {
  it("is the earliest post still due, a queued one included, and not the planning cursor", () => {
    const sent = post(-24, [target("succeeded", "a")]);
    const ready = post(48, [target("ready")]);
    expect(next([sent, post(72, [target("pending")]), ready])).toBe(48);
    expect(next([sent, post(24, [target("queued", "b")]), ready])).toBe(24);
    // One account is done and the other still waits in the queue.
    const half = post(-1, [target("succeeded", "a"), target("queued", "b")]);
    expect(next([half, ready])).toBe(-1);
  });

  it("uses the cursor only while posts remain to be planned", () => {
    expect(next([])).toBe(90);
    expect(next([], { totalPosts: null, nextSequence: 500 })).toBe(90);
    expect(next([post(48, [target("ready")])], { nextSequence: 10 })).toBe(48);
    expect(next([], { nextSequence: 10 })).toBeUndefined();
  });

  it("passes over a post that will not go out at its time", () => {
    const later = post(48, [target("ready")]);
    expect(next([post(24, [target("cancelled")]), later])).toBe(48);
    expect(next([post(24, [target("failed", "a")]), later])).toBe(48);
    // Whether it went out is uncertain, so the owner checks it; it is not sent again.
    expect(next([post(24, [target("review", "a")]), later])).toBe(48);
    // An earlier version of the post.
    expect(next([post(24, [target("pending")], 1), later])).toBe(48);
    // It waited for approval past its time; the Host gives it a new one.
    expect(next([post(-5, [target("review")]), later])).toBe(48);
  });
});
