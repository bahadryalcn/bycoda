export default {
  test: {
    include: ["evals/byfuse/run-gateway.mjs"],
    testTimeout: 9000000,
    hookTimeout: 60000,
  },
};
