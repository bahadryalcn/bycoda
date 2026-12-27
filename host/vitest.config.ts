import { defineConfig } from "vitest/config";
import { selectedTestFiles } from "../scripts/checks/affected-tests.mjs";
import { hostTestSelection } from "../scripts/checks/host-test-selection.mjs";
import { ciTestSequence, hostTestWorkers } from "../scripts/checks/vitest-ci-sequencer.mjs";

const affected = selectedTestFiles("host");
const selection = hostTestSelection(process.env.BYCODA_HOST_TEST_SCOPE ?? "all");
const workers = hostTestWorkers();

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
    // These integration tests launch real Git, Node and PowerShell processes, so
    // one developer computer runs them one file at a time. A CI runner has nothing
    // else to do and runs one file per core.
    ...(workers > 1 ? { maxWorkers: workers } : { fileParallelism: false }),
    // Competing processes can exceed the default 5s budget on every platform,
    // leaving them alive when teardown tries to remove their directories.
    // On CI the limit only has to end a hang: files share the cores there, and a slow
    // Windows runner has needed 30s for a test that usually takes 15s.
    testTimeout: workers > 1 ? 120_000 : 30_000,
    hookTimeout: workers > 1 ? 120_000 : 30_000,
    setupFiles: workers > 1 ? ["scripts/checks/vitest-ci-wait.mjs"] : [],
  },
});
