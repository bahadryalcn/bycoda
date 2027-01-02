import { expect, it, vi } from "vitest";
import type { AgentModel } from "../../src/shared/model/agentModel";
import type { Session } from "../../src/features/sessions/model/session";
import { SessionChangeVersions } from "../storage/session-change-versions";
import { PhoneMessageSuggestions } from "./message-suggestion";
import { SideRunGuard } from "./run-guard";
import { lightSuggestionModel } from "./suggestion-target";

const allow = async () => {};
const ask = { sessionId: "chat", answerId: "a1" };

function setup(run: () => Promise<string>, hasTarget = true) {
  const versions = new SessionChangeVersions();
  const session = {
    harness: "claude",
    cwd: "/work",
    blocks: [
      { id: "u1", role: "user", text: "Run the tests" },
      { id: "a1", role: "assistant", text: "One test failed." },
    ],
  } as unknown as Session;
  const store = {
    versions,
    session: vi.fn(async () => ({ session })),
    subscribeChanges: () => () => {},
    db: { outsideScope: <T>(work: () => T) => work() },
  };
  const provider = vi.fn(run);
  const target = vi.fn(async () =>
    hasTarget
      ? { harness: "claude" as const, cwd: "/tmp/away", model: "haiku", modelSettings: {} }
      : undefined,
  );
  const guard = new SideRunGuard(store);
  const suggestions = new PhoneMessageSuggestions(store, guard, { target, run: provider as never });
  return { suggestions, provider, session, versions };
}

it("runs once per reply, also for two phones and a chat that is opened again", async () => {
  const t = setup(async () => "“Fix the failing test”");
  const both = await Promise.all([
    t.suggestions.suggest(ask, allow),
    t.suggestions.suggest(ask, allow),
  ]);
  expect(both).toEqual([{ text: "Fix the failing test" }, { text: "Fix the failing test" }]);
  expect(await t.suggestions.suggest(ask, allow)).toEqual({ text: "Fix the failing test" });
  expect(t.provider).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ cwd: "/tmp/away", ephemeral: true, intent: "plan" }),
  );
});

it("starts nothing for a reply that is not the last one, without a model, or without access", async () => {
  const t = setup(async () => "Next");
  expect(await t.suggestions.suggest({ ...ask, answerId: "old" }, allow)).toEqual({ text: null });
  const denied = async () => Promise.reject(new Error("Access was removed"));
  expect(await t.suggestions.suggest(ask, denied)).toEqual({ text: null });
  expect(t.provider).not.toHaveBeenCalled();
  const none = setup(async () => "Next", false);
  expect(await none.suggestions.suggest(ask, allow)).toEqual({ text: null });
  expect(none.provider).not.toHaveBeenCalled();
});

it("reads a failed run as no suggestion and tries again the next time", async () => {
  let fail = true;
  const t = setup(async () => {
    if (fail) throw new Error("Provider is offline");
    return "Fix it";
  });
  expect(await t.suggestions.suggest(ask, allow)).toEqual({ text: null });
  fail = false;
  expect(await t.suggestions.suggest(ask, allow)).toEqual({ text: "Fix it" });
});

it("drops the result of a chat that is deleted during the run", async () => {
  let finish!: (text: string) => void;
  const t = setup(() => new Promise((resolve) => (finish = resolve)));
  const pending = t.suggestions.suggest(ask, allow);
  await vi.waitFor(() => expect(t.provider).toHaveBeenCalled());
  t.versions.retire("chat");
  finish("Fix it");
  expect(await pending).toEqual({ text: null });
});

it("uses the chat's account with a light model and never falls back to a large one", () => {
  const model = (name: string) =>
    ({ id: `claude:${name}`, nativeId: name, name, harness: "claude" }) as AgentModel;
  const session = { harness: "claude" as const, providerAccountId: "work" };
  expect(lightSuggestionModel(session, [model("opus"), model("haiku")])).toMatchObject({
    harness: "claude",
    providerAccountId: "work",
    model: expect.stringContaining("haiku"),
  });
  expect(lightSuggestionModel(session, [model("opus")])).toBeUndefined();
  const gemini = { ...model("gemini-4-neon"), id: "antigravity:gemini-4-neon" };
  expect(lightSuggestionModel(session, [gemini, model("minimax-m2.5")])).toBeUndefined();
});
