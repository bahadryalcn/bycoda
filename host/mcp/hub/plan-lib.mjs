import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Bundle the compiler's own ECMAScript declarations, without DOM or Node APIs.
export function planLib(ts) {
  const root = dirname(ts.getDefaultLibFilePath({}));
  const visited = new Set();
  function load(name) {
    if (visited.has(name)) return "";
    visited.add(name);
    const source = readFileSync(join(root, "lib." + name + ".d.ts"), "utf8");
    return source.replace(/^\/\/\/ <reference lib="([\w.]+)"\s*\/>/gm, (_, lib) => load(lib));
  }
  return load("es2023");
}
