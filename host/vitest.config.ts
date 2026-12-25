import { defineConfig } from "vitest/config";
import { selectedTestFiles } from "../scripts/checks/affected-tests.mjs";
import { hostTestSelection } from "../scripts/checks/host-test-selection.mjs";
import { ciTestSequence } from "../scripts/checks/vitest-ci-sequencer.mjs";

const affected = selectedTestFiles("host");
const selection = hostTestSelection(process.env.BYCODA_HOST_TEST_SCOPE ?? "all");

export default defineConfig({
  test: {
    environment: "node",
    sequence: ciTestSequence("host"),
    ...selection,
    // The macOS and Windows scopes list their files; the others match every Host test.
    ...(affected && {
      include: selection.include.includes("host/**/*.test.ts")
        ? affected
        : selection.include.filter((file) => affected.includes(file)),
    }),
    // If all reviewed graphs drift, integration retains every file.
    passWithNoTests: affected !== undefined || process.env.BYCODA_HOST_TEST_SCOPE === "portable",
    // These integration tests launch real Git, Node and PowerShell processes.
    // Competing suites can exceed the default 5s budget on every platform,
    // leaving processes alive when teardown tries to remove their directories.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
