import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { ciTestSequence } from "./scripts/checks/vitest-ci-sequencer.mjs";
import { selectedTestFiles } from "./scripts/checks/affected-tests.mjs";

const affected = selectedTestFiles("web");

export default defineConfig({
  resolve: {
    // The reused Windows node_modules contains top-level and pnpm package copies.
    // These identity-bearing ESM packages must share one test module instance.
    alias: {
      ...Object.fromEntries(
        [
          "@codemirror/state",
          "@codemirror/view",
          "@codemirror/language",
          "@codemirror/commands",
          "@lezer/common",
          "@lezer/highlight",
        ].map((name) => [
          name,
          fileURLToPath(new URL(`./node_modules/${name}/dist/index.js`, import.meta.url)),
        ]),
      ),
      // Isolation reloads motion in every DOM test file. Its single-file CommonJS
      // build replaces a few hundred separate ES modules per file.
      "motion/react": fileURLToPath(
        new URL("./node_modules/motion/dist/cjs/react.js", import.meta.url),
      ),
    },
  },
  test: {
    sequence: ciTestSequence("web"),
    // Each UI worker transforms the provider graph. CPU-count-sized pools on
    // large hosts starve polling and race tests while builds run alongside them.
    maxWorkers: 4,
    // The first test of a file that imports its modules in the test body also pays for
    // their transform. On a busy runner that alone can exceed the default 5s budget.
    testTimeout: 15_000,
    setupFiles: ["tests/browser/support/happy-dom-setup.ts"],
    environment: "node",
    include: affected ?? ["src/**/*.test.ts", "src/**/*.test.tsx", "packages/**/*.test.ts"],
    passWithNoTests: affected !== undefined,
    server: { deps: { inline: [/codemirror/, /lezer/] } },
  },
});
