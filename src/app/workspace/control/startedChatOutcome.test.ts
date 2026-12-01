import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Block, type Session } from "../../../features/sessions/model/session";
import { confirmStartedChat } from "./startedChatOutcome";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const chat = (...blocks: Block[]): Session => ({ ...newSession("codex", "/shop"), blocks });
const message: Block = { id: "first", role: "user", text: "Check the shop" };

it("reports what the Host recorded, also when that takes a while", async () => {
  const read = vi
    .fn(async (): Promise<Session | undefined> => chat(message))
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(chat());
  const outcome = confirmStartedChat(read, message.text);
  await vi.runAllTimersAsync();
  expect(await outcome).toBe("sent");
  expect(read).toHaveBeenCalledTimes(4);
  expect(
    await confirmStartedChat(async () => chat({ ...message, draft: true }), message.text),
  ).toBe("draft");
});

it("never reports a message as sent without its record", async () => {
  // The pane accepted it, and then its budget, its account or the Host refused it.
  for (const read of [
    async () => undefined,
    async () => chat(),
    async () => {
      throw new Error("offline");
    },
    async () => chat({ ...message, text: "Something else" }),
  ]) {
    const outcome = confirmStartedChat(read, message.text);
    await vi.runAllTimersAsync();
    expect(await outcome).toBe("unknown");
  }
});
