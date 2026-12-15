import { parentPort, workerData } from "node:worker_threads";
import { stripTypeScriptTypes } from "node:module";
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

// The worker never evaluates user code in Node. Only JSON crosses the WASM boundary.
async function transform() {
  let js;
  try {
    js = stripTypeScriptTypes(`(\n${workerData.code}\n)`, { mode: "strip" });
  } catch {
    return { error: "Invalid TypeScript. Use a synchronous arrow function with erasable types." };
  }
  const module = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  const deadline = performance.now() + 250;
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  const context = runtime.newContext();
  try {
    const input = context.newString(workerData.json);
    context.setProp(context.global, "inputJSON", input);
    input.dispose();
    const result = context.evalCode(
      `"use strict"; JSON.stringify((${js})(${workerData.reduce ? "..." : ""}JSON.parse(inputJSON)))`,
      "transform.js",
      { type: "global" },
    );
    if (result.error) {
      result.error.dispose();
      return {
        error:
          performance.now() >= deadline
            ? "TypeScript time limit exceeded."
            : "TypeScript transform failed. Check fields and memory use.",
      };
    }
    try {
      if (context.typeof(result.value) !== "string")
        return { error: "Transform must return JSON rows." };
      const json = context.getString(result.value);
      if (Buffer.byteLength(json) > 524288) return { error: "Transform result exceeds 512 KiB." };
      return { json };
    } finally {
      result.value.dispose();
    }
  } finally {
    context.dispose();
    runtime.dispose();
  }
}

if (workerData.types !== undefined) {
  const { checkTransform } = await import("./plan-check.mjs");
  parentPort.postMessage(
    checkTransform(workerData.code, workerData.types, workerData.where, workerData.stateType),
  );
} else parentPort.postMessage(await transform());
