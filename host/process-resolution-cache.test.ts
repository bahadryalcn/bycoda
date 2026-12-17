import { Readable } from "node:stream";
import {
  chmodSync,
  createReadStream,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) };
});
import { clearProviderResolution, resolveProvider } from "./process";

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-fx-resolution-"));
  const candidate = join(directory, process.platform === "win32" ? "fx.exe" : "fx");
  const bytes = Buffer.alloc(7 * 1024 * 1024, "x");
  bytes.write("vercel-labs/fx", 6 * 1024 * 1024);
  writeFileSync(candidate, bytes);
  chmodSync(candidate, 0o755);
  clearProviderResolution();
  vi.stubEnv("PATH", directory);
  vi.mocked(createReadStream).mockClear();
  return {
    directory,
    candidate,
    bytes,
    cleanup: () => {
      clearProviderResolution();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

it("reuses inspected FX identity without rescanning its large launcher and rejects replacement", async () => {
  const f = fixture();
  try {
    expect(await resolveProvider("fx")).toBe(f.candidate);
    expect(createReadStream).toHaveBeenCalledTimes(1);
    expect(await Promise.all(Array.from({ length: 10 }, () => resolveProvider("fx")))).toEqual(
      Array(10).fill(f.candidate),
    );
    expect(createReadStream).toHaveBeenCalledTimes(1);
    renameSync(f.candidate, join(f.directory, "original"));
    writeFileSync(f.candidate, Buffer.alloc(f.bytes.length, "x"));
    chmodSync(f.candidate, 0o755);
    const replacement = await resolveProvider("fx").catch(() => undefined);
    expect(replacement).not.toBe(f.candidate);
    expect(
      vi.mocked(createReadStream).mock.calls.filter(([path]) => String(path) === f.candidate),
    ).toHaveLength(2);
  } finally {
    f.cleanup();
  }
});

it("shares one in-flight scan between concurrent resolutions of the same provider identity", async () => {
  const f = fixture();
  try {
    const results = await Promise.all(Array.from({ length: 5 }, () => resolveProvider("fx")));
    expect(results).toEqual(Array(5).fill(f.candidate));
    expect(createReadStream).toHaveBeenCalledTimes(1);
  } finally {
    f.cleanup();
  }
});

it("does not republish a remembered result when resolution is cleared during original identity read", async () => {
  const f = fixture();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((done) => {
    entered = done;
  });
  const gate = new Promise<void>((done) => {
    release = done;
  });
  vi.mocked(createReadStream).mockImplementationOnce(
    () =>
      Readable.from(
        (async function* () {
          entered();
          await gate;
          yield f.bytes;
        })(),
      ) as ReturnType<typeof createReadStream>,
  );
  try {
    const original = resolveProvider("fx");
    await started;
    clearProviderResolution();
    release();
    expect(await original).toBe(f.candidate);
    expect(await resolveProvider("fx")).toBe(f.candidate);
    expect(createReadStream).toHaveBeenCalledTimes(2);
  } finally {
    release();
    f.cleanup();
  }
});

it("remembers rejected ambiguous launchers by file signature until replaced", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-cursor-reject-cache-"));
  const candidate = join(directory, process.platform === "win32" ? "agent.exe" : "agent");
  writeFileSync(candidate, Buffer.alloc(128 * 1024, "x"));
  chmodSync(candidate, 0o755);
  clearProviderResolution();
  vi.stubEnv("PATH", directory);
  vi.mocked(createReadStream).mockClear();
  try {
    await expect(resolveProvider("cursor")).rejects.toThrow("not installed");
    const firstReads = vi
      .mocked(createReadStream)
      .mock.calls.filter(([path]) => String(path) === candidate).length;
    expect(firstReads).toBe(1);

    // Repeating the probe skips re-reading the unchanged non-Cursor binary.
    await expect(resolveProvider("cursor")).rejects.toThrow("not installed");
    const secondReads = vi
      .mocked(createReadStream)
      .mock.calls.filter(([path]) => String(path) === candidate).length;
    expect(secondReads).toBe(1);

    // Replacing the file with a real Cursor launcher invalidates the negative identity entry.
    renameSync(candidate, join(directory, "unrelated-agent"));
    writeFileSync(candidate, "#!/bin/sh\n# cursor-agent launcher\n");
    chmodSync(candidate, 0o755);
    expect(await resolveProvider("cursor")).toBe(candidate);
  } finally {
    clearProviderResolution();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("deduplicates normalized PATH entries and caches verified Pi launchers without rescanning", async () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-pi-cache-"));
  const firstDir = join(root, "first");
  const secondDir = join(root, "second");
  const pkgRoot = join(firstDir, "node_modules", "@earendil-works", "pi-coding-agent");
  const entry = join(pkgRoot, "dist", "cli.js");
  const windows = process.platform === "win32";
  const candidate = join(firstDir, windows ? "pi.cmd" : "pi");
  const later = join(secondDir, windows ? "pi.cmd" : "pi");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(entry, ".."), { recursive: true });
  mkdirSync(secondDir, { recursive: true });
  writeFileSync(
    join(pkgRoot, "package.json"),
    JSON.stringify({ name: "@earendil-works/pi-coding-agent", bin: { pi: "dist/cli.js" } }),
  );
  writeFileSync(entry, "// pi entry");
  writeFileSync(
    candidate,
    windows
      ? '@ECHO off\r\nSET "_prog=node"\r\n"%_prog%" "%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js" %*\r\n'
      : "#!/bin/sh\n# pi-coding-agent\n",
  );
  writeFileSync(later, windows ? "@ECHO off\r\n" : "#!/bin/sh\n# pi-coding-agent\n");
  chmodSync(candidate, 0o755);
  chmodSync(later, 0o755);
  clearProviderResolution();
  const sep = windows ? ";" : ":";
  vi.stubEnv(
    "PATH",
    windows
      ? [`"${firstDir}\\"`, `${firstDir.toUpperCase()}\\`, secondDir].join(sep)
      : [firstDir, firstDir, secondDir].join(sep),
  );
  vi.mocked(createReadStream).mockClear();
  try {
    expect(await resolveProvider("pi")).toBe(candidate);
    expect(await resolveProvider("pi")).toBe(candidate);
    expect(await resolveProvider("pi")).toBe(candidate);
    // Cached after the first resolution: createReadStream only ran once.
    expect(
      vi.mocked(createReadStream).mock.calls.filter(([path]) => String(path) === candidate),
    ).toHaveLength(1);
  } finally {
    clearProviderResolution();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
