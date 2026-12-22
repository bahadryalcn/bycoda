import { parentPort, receiveMessageOnPort, workerData } from "node:worker_threads";
import { stripTypeScriptTypes } from "node:module";

const INITIAL_WASM_MEMORY_BYTES = 16 * 1024 * 1024;

let quickjsPromise;
function loadQuickJS() {
  return (quickjsPromise ??= Promise.all([
    import("@jitl/quickjs-singlefile-cjs-release-sync"),
    import("quickjs-emscripten-core"),
  ]).then(([variantModule, core]) => ({
    variant: variantModule.default ?? variantModule,
    newQuickJSWASMModuleFromVariant: core.newQuickJSWASMModuleFromVariant,
  })));
}

let cachedQuickJSModulePromise;
function acquireQuickJSModule() {
  return (cachedQuickJSModulePromise ??= loadQuickJS()
    .then(({ variant, newQuickJSWASMModuleFromVariant }) =>
      newQuickJSWASMModuleFromVariant(variant),
    )
    .catch((error) => {
      cachedQuickJSModulePromise = undefined;
      throw error;
    }));
}

let checkTransformPromise;
function loadCheckTransform() {
  return (checkTransformPromise ??= import("./plan-check.mjs").then((m) => m.checkTransform));
}

// Reveal only messages the engine itself writes. Text thrown by the program may carry upstream
// data, and errors leave outside the untrusted result envelope.
const ENGINE_ERROR =
  /^(?:cannot (?:read|set) property '[\w$]{1,64}' of (?:null|undefined)|cannot (?:read|set) property of (?:null|undefined)|'?[\w$]{1,64}'? is not (?:defined|initialized|iterable|a function|a constructor|an object)|(?:value is )?not (?:iterable|a function|a constructor|an object)|out of memory|stack overflow|invalid array length|Arguments must be JSON\.)$/i;
function programError(context, handle, firstLine) {
  let dumped;
  try {
    dumped = context.dump(handle);
  } catch {
    return "Check fields, calls and memory use.";
  }
  const message = typeof dumped?.message === "string" ? dumped.message : "";
  const at = /transform\.js:(\d+)/.exec(typeof dumped?.stack === "string" ? dumped.stack : "");
  const line = at ? Number(at[1]) - firstLine : 0;
  const where = line > 0 ? ` at line ${line}` : "";
  return ENGINE_ERROR.test(message)
    ? `${message}${where}. Check optional fields with ?. and compare with the described types.`
    : `The code threw an error${where}. Check fields, calls and memory use.`;
}

// The worker never evaluates user code in Node. Only JSON crosses the WASM boundary,
// and every execution allocates a fresh QuickJS runtime and context with its own limits.
async function transform(data, id) {
  const program = data.program;
  let js;
  try {
    js = stripTypeScriptTypes(`(\n${data.code}\n)`, { mode: "strip" });
  } catch {
    return { error: "Invalid TypeScript. Use a synchronous arrow function with erasable types." };
  }
  const module = await acquireQuickJSModule();
  const runtime = module.newRuntime();
  runtime.setMemoryLimit((program ? 128 : 16) * 1024 * 1024);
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
        parentPort.postMessage(
          id === undefined ? { call: { alias, json } } : { id, call: { alias, json } },
        );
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
      const input = context.newString(data.json);
      context.setProp(context.global, "inputJSON", input);
      input.dispose();
      source = `"use strict"; JSON.stringify((${js})(${data.reduce ? "..." : ""}JSON.parse(inputJSON)))`;
    }
    const result = context.evalCode(source, "transform.js", { type: "global" });
    if (result.error) {
      try {
        if (expired()) return { error: "TypeScript time limit exceeded." };
        const firstLine = source.slice(0, source.indexOf(js)).split("\n").length;
        return {
          error: `TypeScript ${program ? "program" : "transform"} failed: ${programError(context, result.error, firstLine)}`,
        };
      } finally {
        result.error.dispose();
      }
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
    // Drop the WASM module if a heavy run expanded its linear memory past the initial 16 MiB.
    if (module.getWasmMemory().buffer.byteLength > INITIAL_WASM_MEMORY_BYTES) {
      cachedQuickJSModulePromise = undefined;
    }
  }
}

async function handleJob(data, id) {
  if (data.types !== undefined) {
    const checkTransform = await loadCheckTransform();
    return checkTransform(
      data.code,
      data.types,
      data.where,
      data.stateType,
      data.program,
      data.allowImplicitAny,
    );
  }
  try {
    return await transform(data, id);
  } finally {
    data.program?.port?.close();
  }
}

if (workerData?.mode === "check" || workerData?.mode === "exec") {
  if (workerData.mode === "exec") void acquireQuickJSModule().catch(() => {});
  let chain = Promise.resolve();
  parentPort.on("message", (message) => {
    chain = chain.then(async () => {
      const { id, data } = message;
      try {
        const reply = await handleJob(data, id);
        parentPort.postMessage({ id, ...reply });
      } catch {
        parentPort.postMessage({ id, error: "Isolated TypeScript worker failed." });
      }
    });
  });
} else {
  parentPort.postMessage(await handleJob(workerData, undefined));
}
