import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  // The runtime installer only needs to find an npm entry point; the fake spawn runs nothing.
  const existsSync = (path: Parameters<typeof actual.existsSync>[0]) =>
    String(path).endsWith("npm-cli.js") || actual.existsSync(path);
  return { ...actual, default: { ...actual, existsSync }, existsSync };
});

import { downloadGguf, ggufInstalled, ggufModels } from "./voice-gguf";
import source from "./voice-gguf-catalog.json";

afterEach(() => {
  spawn.mockReset();
  vi.unstubAllGlobals();
});

/** `npm install --prefix <stage>` lays out the runtime entry; every node child exits cleanly. */
function fakeNode() {
  spawn.mockImplementation((_program: string, args: string[]) => {
    const prefix = args.indexOf("--prefix");
    if (prefix >= 0) {
      const entry = join(args[prefix + 1], "node_modules/transcribe-cpp/dist");
      mkdirSync(entry, { recursive: true });
      writeFileSync(join(entry, "index.js"), "");
    }
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("close", 0));
    return child;
  });
}

async function setup(onDisk: string) {
  const home = await mkdtemp(join(tmpdir(), "voice-gguf-"));
  const weights = "GGUF";
  const [catalog] = ggufModels;
  const model = {
    ...catalog,
    size: weights.length,
    sha256: createHash("sha256").update(weights).digest("hex"),
  };
  const voice = join(home, ".bycoda", "voice");
  const path = join(voice, "models", model.folder);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, model.filename), onDisk);
  // A runtime of an earlier engine version and one of its abandoned stages.
  await mkdir(join(voice, "dictation-gguf-0.0.1", "node_modules"), { recursive: true });
  await mkdir(join(voice, "dictation-gguf-0.0.1.stage-abc"));
  const fetcher = vi.fn(async () => new Response(weights));
  vi.stubGlobal("fetch", fetcher);
  fakeNode();
  return { home, voice, path, model, weights, fetcher };
}

it("repairs a missing runtime without fetching a model file already at its catalog size", async () => {
  const { home, voice, path, model, fetcher } = await setup("GGUF");
  try {
    await downloadGguf(home, path, model, new AbortController().signal);
    expect(fetcher).not.toHaveBeenCalled();
    await expect(ggufInstalled(home, path, model)).resolves.toBe(true);
    // Superseded runtimes are removed once the current one is in place.
    await expect(readdir(voice)).resolves.toEqual(
      expect.arrayContaining([`dictation-gguf-${source.engineVersion}`, "models"]),
    );
    expect((await readdir(voice)).filter((name) => name.startsWith("dictation-gguf-"))).toEqual([
      `dictation-gguf-${source.engineVersion}`,
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("downloads again when the file on disk does not match the catalog size", async () => {
  const { home, path, model, weights, fetcher } = await setup("partial-old-weights");
  try {
    await downloadGguf(home, path, model, new AbortController().signal);
    expect(fetcher).toHaveBeenCalledOnce();
    await expect(readFile(join(path, model.filename), "utf8")).resolves.toBe(weights);
    await expect(ggufInstalled(home, path, model)).resolves.toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
