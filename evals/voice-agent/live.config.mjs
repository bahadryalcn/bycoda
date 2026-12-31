/** Real models. No other configuration includes this file; see README.md for the command. */
export default {
  test: {
    environment: "node",
    include: ["evals/voice-agent/live.ts"],
    testTimeout: 1_800_000,
    hookTimeout: 60_000,
    disableConsoleIntercept: true,
  },
};
