import { Worker } from "node:worker_threads";

// One short-lived worker per cold index pass, never one per file. Parse sequentially so
// unrelated 85 MiB checkpoints cannot all be resident at once. Only paths are passed
// as data, never interpolated into executable code. Use the same JSON parser as load().
const source = String.raw`
  const { parentPort, workerData } = require("node:worker_threads");
  const { readFileSync } = require("node:fs");
  function inspect(path) {
    let record;
    try {
      record = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    if (!record.active) return null;
    if (typeof record.active !== "object" || typeof record.cwd !== "string" || !record.cwd)
      throw new SyntaxError("Invalid active checkpoint");
    return record.cwd;
  }
  parentPort.postMessage(workerData.map(inspect));
`;

export function activeManifestDirectories(paths: string[]): Promise<(string | null)[]> {
  if (!paths.length) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const worker = new Worker(source, { eval: true, execArgv: [], workerData: paths });
    let result: (string | null)[] | undefined;
    worker.once("message", (directories: (string | null)[]) => {
      result = directories;
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code === 0 && result?.length === paths.length) resolve(result);
      else reject(new Error("Checkpoint index failed to finish"));
    });
  });
}
