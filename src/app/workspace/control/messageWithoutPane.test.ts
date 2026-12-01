import { beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";

const host = vi.hoisted(() => ({
  send: vi.fn(),
  started: vi.fn(),
  pane: undefined as object | undefined,
}));
vi.mock("../../../features/connections/public/remoteSessionActions", () => ({
  remoteSessionActions: () => host.pane,
}));
vi.mock("./appRequest", () => ({
  AppRequestUnknownError: class extends Error {},
  isStartedChat: host.started,
  sendAppRequest: host.send,
}));

import { AppRequestUnknownError } from "./appRequest";
import { goesWithoutPane, sendWithoutPane } from "./messageWithoutPane";

let chat: Session;
const message = () => ({ session: chat, text: "Check the shop", occasion: "request" });
const ids = () => host.send.mock.calls.map(([input]) => input.requestId);

beforeEach(() => {
  // A new chat id, so no test finds another one's unsettled message.
  chat = newSession("codex", "/shop");
  host.pane = undefined;
  host.started.mockReset().mockResolvedValue(true);
  host.send.mockReset().mockResolvedValue({ alreadyRecorded: false, draft: false });
});

it("leaves open and unstarted chats to their pane", async () => {
  expect(await goesWithoutPane(message())).toBe(true);
  host.started.mockResolvedValue(false);
  expect(await goesWithoutPane(message())).toBe(false);
  host.started.mockResolvedValue(true);
  host.pane = {};
  expect(await goesWithoutPane(message())).toBe(false);
});

it("passes on that the Host cannot say whether the chat started", async () => {
  host.started.mockRejectedValue(new Error("offline"));
  await expect(goesWithoutPane(message())).rejects.toThrow("offline");
});

it("keeps the request id after a lost reply, also when the tab woke up before the retry", async () => {
  host.send.mockRejectedValueOnce(new AppRequestUnknownError());
  await expect(sendWithoutPane(message())).rejects.toBeInstanceOf(AppRequestUnknownError);
  host.pane = {};
  expect(await goesWithoutPane(message())).toBe(true);
  host.send.mockRejectedValueOnce(new Error("Session is busy"));
  await expect(sendWithoutPane(message())).rejects.toThrow("busy");
  host.send.mockResolvedValueOnce({ alreadyRecorded: true, draft: false });
  await sendWithoutPane(message());
  expect(new Set(ids()).size).toBe(1);
  // The message is settled, so the same text is a new message again.
  expect(await goesWithoutPane(message())).toBe(false);
  await sendWithoutPane(message());
  expect(new Set(ids()).size).toBe(2);
});

it("uses a new request id after a refusal, and passes on its reason", async () => {
  host.send.mockRejectedValueOnce(new Error("Session is busy or has an unsent draft."));
  await expect(sendWithoutPane(message())).rejects.toThrow("busy");
  await sendWithoutPane(message());
  expect(new Set(ids()).size).toBe(2);
});

it("sends one request for the same message asked for twice at once", async () => {
  await Promise.all([sendWithoutPane(message()), sendWithoutPane(message())]);
  expect(host.send).toHaveBeenCalledOnce();
});

it("sends a new request with the same text, and never sends a retry again", async () => {
  host.send.mockRejectedValueOnce(new AppRequestUnknownError());
  await sendWithoutPane({ ...message(), occasion: "first" }).catch(() => undefined);
  // The Host has the first message, so its retry only finds it.
  host.send.mockResolvedValueOnce({ alreadyRecorded: true, draft: false });
  expect(await sendWithoutPane({ ...message(), occasion: "first" })).toMatchObject({
    earlier: true,
  });
  expect(await sendWithoutPane({ ...message(), occasion: "second" })).toMatchObject({
    earlier: false,
  });
  const [first, retry, second] = ids();
  expect(retry).toBe(first);
  expect(second).not.toBe(first);
});

it("does not count a lost reply to its own first attempt as an earlier message", async () => {
  host.send.mockResolvedValueOnce({ alreadyRecorded: true, draft: false });
  expect(await sendWithoutPane(message())).toMatchObject({ earlier: false });
});

it("passes on whether the app sends it by itself", async () => {
  await sendWithoutPane({ ...message(), automatic: true });
  await sendWithoutPane({ ...message(), occasion: "owner" });
  expect(host.send.mock.calls.map(([input]) => input.automatic)).toEqual([true, undefined]);
});
