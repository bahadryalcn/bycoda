import { beforeEach, expect, it, vi } from "vitest";
import { RESUME_PROMPT } from "../../../features/sessions/model/inFlight";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { resetSessionsStore, sessionsRef } from "../../../features/sessions/model/sessionsStore";

const host = vi.hoisted(() => ({
  read: vi.fn(),
  direct: vi.fn(),
  send: vi.fn(),
  wait: vi.fn(),
}));
vi.mock("../sessions/submit/paneReady", () => ({ waitForPane: host.wait }));
vi.mock("./appRequest", () => ({ readStartedSession: host.read }));
vi.mock("./messageWithoutPane", () => ({
  goesWithoutPane: host.direct,
  sendWithoutPane: host.send,
}));

import { resumeAtReset } from "./resumeAtReset";

const past = Date.now() - 3_600_000;
let chat: Session;
const inPane = vi.fn();

beforeEach(() => {
  chat = {
    ...newSession("codex", "/shop"),
    usageLimit: { resetsAt: past, resumeAtReset: true },
  };
  resetSessionsStore([chat]);
  inPane.mockReset();
  host.wait.mockReset().mockResolvedValue(undefined);
  host.direct.mockReset().mockResolvedValue(true);
  host.send.mockReset().mockResolvedValue("request");
  host.read.mockReset().mockImplementation(async () => ({ session: { ...chat } }));
});

it("sends through an open chat's pane once it is ready", async () => {
  host.direct.mockResolvedValue(false);
  inPane.mockReturnValue(true);
  await resumeAtReset(chat, inPane);
  expect(host.wait.mock.invocationCallOrder[0]).toBeLessThan(inPane.mock.invocationCallOrder[0]);
  expect(inPane).toHaveBeenCalledExactlyOnceWith(chat.id, expect.any(Function));
  expect(host.send).not.toHaveBeenCalled();
});

it("keeps an open chat's limit and gives the reason when its pane refuses", async () => {
  host.direct.mockResolvedValue(false);
  inPane.mockImplementationOnce((_id, onRefused) => {
    onRefused("A rewind is in progress.");
    return false;
  });
  await expect(resumeAtReset(chat, inPane)).rejects.toThrow("A rewind is in progress.");
  inPane.mockReturnValue(false);
  await expect(resumeAtReset(chat, inPane)).rejects.toThrow("The chat did not take the message.");
  expect(sessionsRef.current[0].usageLimit).toBe(chat.usageLimit);
});

it("does not send in an open chat when the Host no longer waits", async () => {
  host.direct.mockResolvedValue(false);
  host.read.mockResolvedValue({ session: { ...chat, usageLimit: undefined } });
  await resumeAtReset(chat, inPane);
  expect(inPane).not.toHaveBeenCalled();
  expect(sessionsRef.current[0].usageLimit).toBeUndefined();
});

it("does not send in an open chat that changed while it waited", async () => {
  host.direct.mockResolvedValue(false);
  host.wait.mockImplementation(async () => resetSessionsStore([{ ...chat, busy: true }]));
  await resumeAtReset(chat, inPane);
  expect(inPane).not.toHaveBeenCalled();
});

it("resumes a sleeping chat, and only while the Host still waits for the reset", async () => {
  await resumeAtReset(chat, inPane);
  expect(inPane).not.toHaveBeenCalled();
  const sent = host.send.mock.calls[0][0];
  expect(sent).toMatchObject({ text: RESUME_PROMPT, occasion: `usage-limit:${past}` });
  expect(sent.allows(chat)).toBe(true);
  expect(sent.allows({ ...chat, usageLimit: undefined })).toBe(false);
  expect(sent.allows({ ...chat, usageLimit: { resetsAt: past, resumeAtReset: false } })).toBe(
    false,
  );
  expect(sessionsRef.current[0].usageLimit).toBeUndefined();
});

it("keeps the limit when the chat refuses or the outcome is unknown", async () => {
  host.send.mockRejectedValue(new Error("Session is busy or has an unsent draft."));
  await expect(resumeAtReset(chat, inPane)).rejects.toThrow("busy");
  expect(sessionsRef.current[0].usageLimit).toBe(chat.usageLimit);
});

it("sends nothing when a first attempt already continued the chat", async () => {
  host.read.mockResolvedValue({ session: { ...chat, usageLimit: undefined } });
  await resumeAtReset(chat, inPane);
  expect(host.send).not.toHaveBeenCalled();
  expect(sessionsRef.current[0].usageLimit).toBeUndefined();
});

it("waits for a later reset that only the Host knows", async () => {
  const later = { resetsAt: Date.now() + 3_600_000, resumeAtReset: true };
  host.read.mockResolvedValue({ session: { ...chat, usageLimit: later } });
  await resumeAtReset(chat, inPane);
  expect(host.send).not.toHaveBeenCalled();
  expect(sessionsRef.current[0].usageLimit).toEqual(later);
});

it("uses the reset time the app looked up when the Host has none", async () => {
  host.read.mockResolvedValue({ session: { ...chat, usageLimit: { resumeAtReset: true } } });
  await resumeAtReset(chat, inPane);
  expect(host.send).toHaveBeenCalledOnce();
});
