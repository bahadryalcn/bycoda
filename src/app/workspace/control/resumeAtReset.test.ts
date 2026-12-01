import { beforeEach, expect, it, vi } from "vitest";
import { registerRemoteSessionActions } from "../../../features/connections/model/remoteSessionActions";
import { isResuming } from "../../../features/connections/model/resumeAttempts";
import { RESUME_PROMPT } from "../../../features/sessions/model/inFlight";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { resetSessionsStore, sessionsRef } from "../../../features/sessions/model/sessionsStore";

const host = vi.hoisted(() => ({ read: vi.fn(), send: vi.fn(), time: vi.fn() }));
vi.mock("./appRequest", () => ({ readStartedSession: host.read }));
vi.mock("./messageWithoutPane", () => ({ sendWithoutPane: host.send }));
vi.mock("./resetTimes", async (original) => ({
  ...(await original<typeof import("./resetTimes")>()),
  knownResetTime: host.time,
}));

import { resumeAtReset, ResumeWaitsError } from "./resumeAtReset";

const past = Date.now() - 3_600_000;
let chat: Session;
const pane = (ownerActing: () => boolean) =>
  registerRemoteSessionActions(chat.id, { ownerActing } as never);

beforeEach(() => {
  chat = {
    ...newSession("codex", "/shop"),
    usageLimit: { resetsAt: past, resumeAtReset: true },
  };
  resetSessionsStore([chat]);
  host.send.mockReset().mockResolvedValue({ requestId: "request", earlier: false });
  host.read.mockReset().mockImplementation(async () => ({ session: { ...chat } }));
  host.time.mockReset().mockImplementation(({ session }) => session.usageLimit?.resetsAt);
});

it("sends to the Host with and without a pane, and clears the limit only after it accepted", async () => {
  for (const open of [false, true]) {
    resetSessionsStore([chat]);
    const release = open ? pane(() => false) : () => undefined;
    let accept!: (value: object) => void;
    host.send.mockImplementationOnce(() => new Promise((resolve) => (accept = resolve)));
    const resumed = resumeAtReset(chat);
    await vi.waitFor(() => expect(accept).toBeDefined());
    expect(sessionsRef.current[0].usageLimit).toBe(chat.usageLimit);
    accept({ requestId: "request", earlier: false });
    await resumed;
    expect(sessionsRef.current[0].usageLimit).toBeUndefined();
    release();
  }
  expect(host.send).toHaveBeenCalledTimes(2);
});

it("sends an automatic message, and only for the limit it read", async () => {
  await resumeAtReset(chat);
  const sent = host.send.mock.calls[0][0];
  expect(sent).toMatchObject({ text: RESUME_PROMPT, automatic: true });
  expect(sent.allows(chat)).toBe(true);
  for (const changed of [
    { usageLimit: undefined },
    { usageLimit: { resetsAt: past, resumeAtReset: false } },
    { usageLimit: { resetsAt: past + 1, resumeAtReset: true } },
    { providerAccountId: "other" },
    { blocks: [{ id: "new", role: "user" as const, text: "Hello" }] },
  ])
    expect(sent.allows({ ...chat, ...changed })).toBe(false);
});

it("keeps one occasion for a retry, and uses another for a new limit", async () => {
  host.send.mockRejectedValueOnce(new Error("No answer"));
  await resumeAtReset(chat).catch(() => undefined);
  await resumeAtReset(chat);
  resetSessionsStore([chat]);
  host.read.mockResolvedValue({
    session: { ...chat, blocks: [{ id: "new", role: "user", text: "Hello" }] },
  });
  await resumeAtReset(chat);
  const [first, retry, next] = host.send.mock.calls.map(([message]) => message.occasion);
  expect(retry).toBe(first);
  expect(next).not.toBe(first);
});

it("keeps the limit when the Host or a budget refuses, and when the outcome is unknown", async () => {
  for (const reason of ["Session is busy", "Budget reached", "Outcome is unknown"]) {
    host.send.mockRejectedValueOnce(new Error(reason));
    await expect(resumeAtReset(chat)).rejects.toThrow(reason);
    expect(sessionsRef.current[0].usageLimit).toBe(chat.usageLimit);
    expect(isResuming(chat.id)).toBe(false);
  }
});

it("lets only one resume run at a time", async () => {
  let accept!: (value: object) => void;
  host.send.mockImplementationOnce(() => new Promise((resolve) => (accept = resolve)));
  const first = resumeAtReset(chat);
  expect(isResuming(chat.id)).toBe(true);
  await expect(resumeAtReset(chat)).rejects.toBeInstanceOf(ResumeWaitsError);
  await vi.waitFor(() => expect(accept).toBeDefined());
  accept({});
  await first;
  expect(host.send).toHaveBeenCalledOnce();
});

it("lets the owner's message, change or Stop go first, up to the moment it sends", async () => {
  let acting = false;
  const release = pane(() => acting);
  await resumeAtReset(chat);
  const { admit } = host.send.mock.calls[0][0];
  resetSessionsStore([chat]);
  expect(admit).not.toThrow();
  acting = true;
  expect(admit).toThrow(ResumeWaitsError);
  acting = false;
  for (const sessions of [
    [],
    [{ ...chat, busy: true }],
    [{ ...chat, usageLimit: { ...chat.usageLimit, resumeAtReset: false } }],
  ]) {
    resetSessionsStore(sessions);
    expect(admit).toThrow(ResumeWaitsError);
  }
  release();
});

it("sends nothing when the Host has no limit any more, or one that resets later", async () => {
  const later = { resetsAt: Date.now() + 3_600_000, resumeAtReset: true };
  for (const usageLimit of [undefined, later]) {
    resetSessionsStore([chat]);
    host.read.mockResolvedValue({ session: { ...chat, usageLimit } });
    await resumeAtReset(chat);
    expect(sessionsRef.current[0].usageLimit).toEqual(usageLimit);
  }
  expect(host.send).not.toHaveBeenCalled();
});

it("waits when the Host has a new limit without a time, and drops the old limit's time", async () => {
  host.read.mockResolvedValue({ session: { ...chat, usageLimit: { resumeAtReset: true } } });
  await resumeAtReset(chat);
  expect(host.send).not.toHaveBeenCalled();
  expect(sessionsRef.current[0].usageLimit).toEqual({ resumeAtReset: true });
});

it("uses the time that was found for the Host's exact limit", async () => {
  host.read.mockResolvedValue({ session: { ...chat, usageLimit: { resumeAtReset: true } } });
  host.time.mockReturnValue(past);
  await resumeAtReset(chat);
  expect(host.send).toHaveBeenCalledOnce();
});
