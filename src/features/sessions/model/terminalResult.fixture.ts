import type { TerminalCitation } from "./chatCitation";

/** A failed run as a citation, for tests of the places that show or index a message. */
export const terminalResultFixture: TerminalCitation = {
  version: 1,
  id: "run",
  text: "1 failed",
  comment: "",
  terminal: {
    command: "pnpm test",
    cwd: "/work/shop",
    shell: "bash",
    exitCode: 1,
    truncated: false,
  },
};
