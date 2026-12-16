import { parentPort, receiveMessageOnPort, workerData } from "node:worker_threads";
import { stripTypeScriptTypes } from "node:module";
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

// The worker never evaluates user code in Node. Only JSON crosses the WASM boundary.
async function transform() {
  const program = workerData.program;
  let js;
  try {
    js = stripTypeScriptTypes(`(\n${workerData.code}\n)`, { mode: "strip" });
  } catch {
    return { error: "Invalid TypeScript. Use a synchronous arrow function with erasable types." };
  }
  const module = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = module.newRuntime();
  runtime.setMemoryLimit((program ? 32 : 16) * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  // Compute time only. Time blocked on a Host read extends the budget, up to the plan deadline.
  let deadline = performance.now() + (program ? 1000 : 250);
  const expired = () =>
    performance.now() >= deadline || (program && Date.now() >= program.deadline);
  runtime.setInterruptHandler(expired);
  const context = runtime.newContext();
  try {
    let source;
    if (program) {
      const input = context.newString(program.inputJson ?? "{}");
      context.setProp(context.global, "programInputJSON", input);
      input.dispose();
      const flag = new Int32Array(program.shared);
      const call = context.newFunction("call", (aliasHandle, jsonHandle) => {
        const alias = context.getString(aliasHandle);
        const json = context.getString(jsonHandle);
        const started = performance.now();
        Atomics.store(flag, 0, 0);
        parentPort.postMessage({ call: { alias, json } });
        // The Host validates and performs the read, then posts the reply and wakes this thread.
        const state = Atomics.wait(flag, 0, 0, Math.max(0, program.deadline - Date.now()));
        deadline += performance.now() - started;
        const reply = state === "timed-out" ? undefined : receiveMessageOnPort(program.port);
        if (!reply || typeof reply.message?.json !== "string") throw new Error("MCP read stopped.");
        return context.newString(reply.message.json);
      });
      context.setProp(context.global, "__bycodaCall", call);
      call.dispose();
      source =
        `"use strict";\n` +
        `const __mcp = ((call, names) => {\n` +
        `  const mcp = Object.create(null);\n` +
        `  for (const name of names) mcp[name] = (args) => {\n` +
        `    const json = JSON.stringify(args === undefined ? {} : args);\n` +
        `    if (typeof json !== "string") throw new TypeError("Arguments must be JSON.");\n` +
        `    return JSON.parse(call(name, json));\n` +
        `  };\n` +
        `  return Object.freeze(mcp);\n` +
        `})(globalThis.__bycodaCall, ${JSON.stringify(program.aliases)});\n` +
        `delete globalThis.__bycodaCall;\n` +
        `JSON.stringify((${js})(__mcp, JSON.parse(programInputJSON)))`;
    } else {
      const input = context.newString(workerData.json);
      context.setProp(context.global, "inputJSON", input);
      input.dispose();
      source = `"use strict"; JSON.stringify((${js})(${workerData.reduce ? "..." : ""}JSON.parse(inputJSON)))`;
    }
    const result = context.evalCode(source, "transform.js", { type: "global" });
    if (result.error) {
      result.error.dispose();
      return {
        error: expired()
          ? "TypeScript time limit exceeded."
          : program
            ? "TypeScript program failed. Check fields, calls and memory use."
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
    checkTransform(
      workerData.code,
      workerData.types,
      workerData.where,
      workerData.stateType,
      workerData.program,
    ),
  );
} else parentPort.postMessage(await transform());
