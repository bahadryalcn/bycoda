// node:sqlite prints "ExperimentalWarning: SQLite is an experimental feature"
// on Node 22, and Node 25+ warns when code probes globalThis.localStorage
// without --localstorage-file. The Host relies on node:sqlite deliberately and
// CLI commands promise machine-readable, warning-free stderr. Drop only these
// known runtime warnings; every other warning still reaches Node's default
// reporter. Bundlers hoist external imports such as node:sqlite above this
// module, but Node emits the warning on a later tick, so filtering the
// listeners synchronously here is early enough.
const SUPPRESSED_EXPERIMENTAL_WARNINGS = [
  "SQLite is an experimental feature",
  "localStorage is not available because --localstorage-file was not provided",
  "`--localstorage-file` was provided without a valid path",
];

export function isSuppressedExperimentalWarning(warning: Error): boolean {
  return (
    warning.name === "ExperimentalWarning" &&
    SUPPRESSED_EXPERIMENTAL_WARNINGS.some((prefix) => warning.message.startsWith(prefix))
  );
}

const defaults = process.listeners("warning");
process.removeAllListeners("warning");
process.on("warning", (warning: Error) => {
  if (isSuppressedExperimentalWarning(warning)) return;
  for (const listener of defaults) listener.call(process, warning);
});
