import { beforeEach, expect, it, vi } from "vitest";
import { RESUME_PROMPT } from "../../../features/sessions/model/inFlight";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { resetSessionsStore, sessionsRef } from "../../../features/sessions/model/sessionsStore";

const host = vi.hoisted(() => ({ read: vi.fn(), direct: vi.fn(), send: vi.fn() }));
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
  host.direct.mockReset().mockResolvedValue(true);
  host.send.mockReset().mockResolvedValue("request");
  host.read.mockReset().mockImplementation(async () => ({ session: { ...chat } }));
});

it("leaves an open chat to its pane", async () => {
  host.direct.mockResolvedValue(false);
  await resumeAtReset(chat, inPane);
  expect(inPane).toHaveBeenCalledExactlyOnceWith(chat.id);
  expect(host.send).not.toHaveBeenCalled();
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
