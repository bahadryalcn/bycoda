import type { Session } from "../../../src/features/sessions/model/session";

/** What the pane's Host stand-in asks of the fixture, which owns the chat. */
export const fixtureHost: {
  current: () => Session | undefined;
  approve: (requestId: number, decision: "allow" | "deny") => void;
} = {
  current: () => undefined,
  approve: () => {
    throw new Error("The fixture Host has no chat yet");
  },
};
