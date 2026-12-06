import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import type { Logger } from "babel-plugin-react-compiler";
import { invalidateGuardModules, reactCompilerGuard } from "./reactCompilerGuard";

// Babel Compiler 1.0 exposes diagnostics through logger; reportDiagnostics is
// an option of the native OXC compiler, which this pipeline does not use.
const reportDiagnostics: Logger["logEvent"] = (filename, event) => {
  if (event.kind === "CompileError" || event.kind === "CompileDiagnostic") {
    const detail = event.detail;
    console.warn(`[react-compiler] ${filename}:${event.fnLoc?.start.line ?? 0} ${detail.reason}`);
  } else if (event.kind === "CompileSkip") {
    console.warn(`[react-compiler] ${filename}:${event.fnLoc?.start.line ?? 0} ${event.reason}`);
  } else if (event.kind === "PipelineError") {
    console.warn(`[react-compiler] ${filename}: ${event.data}`);
  }
};

const WORKERS = /(?:[\\/]workers?[\\/]|\.worker\.[jt]sx?$)/;
const NODE_MODULES = /[\\/]node_modules[\\/]/;
/** Compiled in full ("infer"): shared UI, the session surface, the shell and the sync, terminal,
 * projects and notifications features. The guard pass
 * opts out each function that reads state the compiler cannot see. Rule bycoda/compiler-owns-memo bans manual
 * memoization in these folders: keep scripts/checks/oxlint-plugin/rules/compiler-owns-memo.mjs
 * in step with this pattern. */
const INFERRED =
  /[\\/]src[\\/](?:shared[\\/]ui|features[\\/]sessions[\\/]ui|features[\\/]sync|features[\\/]terminal|features[\\/]projects|features[\\/]notifications|app[\\/]shell)[\\/].*\.[jt]sx?$/;

function compilerPass(include: RegExp, exclude: RegExp[], compilationMode: "infer" | "annotation") {
  return babel({
    include,
    exclude,
    // Runs first: marks functions that read state the compiler cannot see "use no memo".
    plugins: [reactCompilerGuard({ annotation: compilationMode === "annotation" })],
    presets: [
      reactCompilerPreset({
        compilationMode,
        logger: { logEvent: reportDiagnostics },
      }),
    ],
  });
}

/** Inferred areas compile in full; elsewhere only functions marked "use memo" do. */
export function reactCompiler() {
  return [
    compilerPass(INFERRED, [NODE_MODULES, WORKERS], "infer"),
    compilerPass(/[\\/]src[\\/].*\.[jt]sx?$/, [NODE_MODULES, WORKERS, INFERRED], "annotation"),
    {
      // The dev server and watch builds report each changed file; the guard drops its import
      // analysis when one it read changed. A one-shot build sees no changes and never rechecks.
      name: "bycoda-react-compiler-guard-invalidate",
      watchChange(id: string) {
        invalidateGuardModules(id);
      },
    },
  ];
}
