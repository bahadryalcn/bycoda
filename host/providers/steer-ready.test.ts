import { expect, it } from "vitest";
import { hostProviders } from "./providers";

// The Host waits for `steerReady` before it writes a steer (see `engine-steer.test.ts`); a provider
// without it is treated as always ready, so a missing entry would let a steer run after its turn.
it.each(["claude", "codex"] as const)(
  "%s tells the Host when it cannot take a steer yet, through every provider wrapper",
  (id) => {
    expect(hostProviders[id].steerReady).toEqual(expect.any(Function));
  },
);

it("answers for a session that has no live turn without waiting", () => {
  // Codex lets the steer itself refuse an unknown session; Claude has nothing to steer.
  expect(hostProviders.codex.steerReady!("no-such-session")).toBe(true);
  expect(hostProviders.claude.steerReady!("no-such-session")).toBe(false);
});
