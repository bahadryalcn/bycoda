import { defineConfig } from "vitest/config";

// The H1 benchmark runs under vitest only to load the Host's TypeScript. It is not a test
// suite: `host/vitest.config.ts` does not include `host/perf/`, and the entry file is not
// named `*.test.ts`. One fork keeps process-wide metrics (CPU, memory) attributable.
export default defineConfig({
  test: {
    environment: "node",
    include: ["host/perf/h1.run.ts"],
    pool: "forks",
    fileParallelism: false,
    maxWorkers: 1,
    isolate: true,
    testTimeout: 0,
    hookTimeout: 0,
    teardownTimeout: 60_000,
    disableConsoleIntercept: true,
    reporters: ["dot"],
    passWithNoTests: false,
  },
});
