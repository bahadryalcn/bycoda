import { describe, expect, it } from "vitest";
import type { SocialJob, SocialSnapshot } from "../../model/social";
import { draftGate, postHasLockingJob, publishGate } from "./contentGate";
import type { Problem } from "./contentRules";

const shell = { hostOnline: true, unreachable: false, aiStopped: false };
const snapshot = { sendingEnabled: true } as SocialSnapshot;
const base = { snapshot, projectId: "p1", shell, busy: false };
const problem = (text: string, patch: Partial<Problem> = {}): Problem => ({
  text,
  kind: "missing",
  ...patch,
});

describe("publish gate", () => {
  it("gives the first closed reason in the order the owner fixes things", () => {
    expect(publishGate({ ...base, snapshot: undefined, problems: [] })).toEqual({
      disabled: true,
      disabledReason: "Loading accounts…",
    });
    expect(publishGate({ ...base, projectId: undefined, problems: [] })).toMatchObject({
      disabled: true,
      disabledReason: "Choose a project first.",
    });
    expect(
      publishGate({ ...base, shell: { ...shell, hostOnline: false }, problems: [] }),
    ).toMatchObject({
      disabled: true,
    });
    expect(publishGate({ ...base, locked: "Locked.", problems: [problem("x")] })).toEqual({
      disabled: true,
      disabledReason: "Locked.",
    });
  });

  it("names the offline computer before a lock, and sending only when the post is ready", () => {
    const off = { sendingEnabled: false } as SocialSnapshot;
    const offline = { ...shell, hostOnline: false };
    expect(publishGate({ ...base, shell: offline, locked: "Locked.", problems: [] })).toMatchObject(
      { disabledReason: "Bycoda cannot reach this computer. Your post stays here." },
    );
    expect(publishGate({ ...base, snapshot: off, problems: [problem("First.")] })).toMatchObject({
      disabledReason: "First.",
    });
    expect(publishGate({ ...base, snapshot: off, problems: [] })).toEqual({
      disabled: true,
      disabledReason: "Sending is off on this computer.",
      sendingOff: true,
    });
    expect(
      publishGate({
        ...base,
        snapshot: { sendingEnabled: true, stopped: true } as SocialSnapshot,
        problems: [],
      }),
    ).toMatchObject({ sendingOff: true });
  });

  it("shows the first problem as the reason, and is enabled when there are none", () => {
    expect(publishGate({ ...base, problems: [problem("First."), problem("Second.")] })).toEqual({
      disabled: true,
      disabledReason: "First.",
      problem: problem("First."),
    });
    expect(publishGate({ ...base, problems: [] })).toEqual({ disabled: false });
  });

  it("keeps a draft open for a permission problem, which only publishing needs", () => {
    const found = problem("No permission.", { accountId: "qa", fix: "accounts" });
    expect(publishGate({ ...base, problems: [found] })).toMatchObject({ problem: found });
    expect(draftGate({ ...base, hasAccounts: true, hasContent: true })).toEqual({
      disabled: false,
    });
  });
});

describe("draft gate", () => {
  it("needs an account and content but not sending", () => {
    const noSending = { ...base, snapshot: { sendingEnabled: false } as SocialSnapshot };
    expect(draftGate({ ...noSending, hasAccounts: true, hasContent: true })).toEqual({
      disabled: false,
    });
    expect(draftGate({ ...noSending, hasAccounts: false, hasContent: true })).toMatchObject({
      disabledReason: "Choose at least one account.",
    });
    expect(draftGate({ ...noSending, hasAccounts: true, hasContent: false })).toMatchObject({
      disabledReason: "Write the post or attach media.",
    });
  });
});

describe("post lock by job state", () => {
  const job = (campaignId: string, status: SocialJob["status"]) =>
    ({ campaignId, status }) as SocialJob;

  it.each(["queued", "running", "succeeded", "review"] as const)(
    "locks a post with a %s job",
    (status) => {
      expect(postHasLockingJob("c1", [job("c1", status)])).toBe(true);
    },
  );

  it.each(["failed", "cancelled"] as const)(
    "leaves a post with only a %s job editable",
    (status) => {
      expect(postHasLockingJob("c1", [job("c1", status)])).toBe(false);
    },
  );

  it("locks a failed post when a newer retry is queued, and ignores other posts", () => {
    expect(postHasLockingJob("c1", [job("c1", "failed"), job("c1", "queued")])).toBe(true);
    expect(postHasLockingJob("c1", [job("c2", "queued")])).toBe(false);
    expect(postHasLockingJob("c1", [])).toBe(false);
  });

  it("locks an older post from the Host's state when its jobs are not loaded", () => {
    expect(postHasLockingJob("c1", [], "succeeded")).toBe(true);
    expect(postHasLockingJob("c1", [], "partial")).toBe(true);
    expect(postHasLockingJob("c1", [], "draft")).toBe(false);
    expect(postHasLockingJob("c1", [], "failed")).toBe(false);
  });

  it("follows the Host's lock flag when a failed or paused state outranks a sent job", () => {
    expect(postHasLockingJob("c1", [], "failed", true)).toBe(true);
    expect(postHasLockingJob("c1", [], "paused", true)).toBe(true);
    expect(postHasLockingJob("c1", [], "failed", false)).toBe(false);
    // A job loaded since the Host's answer still locks the post.
    expect(postHasLockingJob("c1", [job("c1", "queued")], "draft", false)).toBe(true);
  });
});

it("blocks a draft save until every missing selected target is explicitly removed", () => {
  const input = { ...base, hasAccounts: true, hasContent: true };
  expect(draftGate({ ...input, hasMissingAccounts: true })).toMatchObject({
    disabled: true,
    disabledReason: "A chosen account is no longer available.",
  });
  expect(draftGate({ ...input, hasMissingAccounts: false })).toEqual({ disabled: false });
});
