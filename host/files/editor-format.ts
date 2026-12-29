import { execFileAsync } from "../../src/shared/lib/processExecution.node";

import { NATIVE_FORMAT_MAX_RESULT_BYTES } from "../../src/shared/model/host-contracts/native-services";

export type EditorFormatResult = { formatted: string; cursorOffset: number };

const FORMAT_OUTPUT_CAPACITY_ERROR = "Project formatter output exceeds its reserved capacity";

/** Run project code/config in a bounded, isolated process, without writing the file. */
export function formatWorkspaceText(
  root: string,
  path: string,
  source: unknown,
  cursorOffset: unknown,
): Promise<EditorFormatResult | null> {
  if (typeof source !== "string" || source.length > 512 * 1024)
    throw new Error("File is too large to format (maximum 512 KB).");
  if (
    !Number.isSafeInteger(cursorOffset) ||
    (cursorOffset as number) < 0 ||
    (cursorOffset as number) > source.length
  )
    throw new Error("Invalid formatting cursor offset");
  // Launched from bycoda's own Vite+ toolchain, VP_VERSION would make Oxfmt load the
  // enclosing vite.config `fmt` instead of the project's own .oxfmtrc.
  const env = { ...process.env };
  delete env.VP_VERSION;
  return (async () => {
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(
        process.execPath,
        ["--input-type=module", "-e", FORMAT_WORKER],
        {
          cwd: root,
          env,
          windowsHide: true,
          timeout: 20_000,
          maxBuffer: NATIVE_FORMAT_MAX_RESULT_BYTES,
          input: JSON.stringify({ root, path, source, cursorOffset }),
        },
      ));
    } catch (caught) {
      const error = caught as { code?: unknown; message?: unknown; stderr?: unknown };
      if (
        error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
        typeof error.message === "string" &&
        /\bstdout\b/i.test(error.message)
      ) {
        throw new Error(FORMAT_OUTPUT_CAPACITY_ERROR);
      }
      const stderr = typeof error?.stderr === "string" ? error.stderr : "";
      throw new Error(stderr.trim().slice(0, 2000) || "Project formatter failed or timed out.");
    }
    let result: EditorFormatResult | null;
    try {
      result = JSON.parse(stdout) as EditorFormatResult | null;
    } catch {
      throw new Error("Invalid project formatter response");
    }
    if (
      result !== null &&
      Buffer.byteLength(JSON.stringify(result)) > NATIVE_FORMAT_MAX_RESULT_BYTES
    ) {
      throw new Error(FORMAT_OUTPUT_CAPACITY_ERROR);
    }
    return result;
  })();
}

// Use the project's installed tools, never npx/downloads or arbitrary package scripts.
const FORMAT_WORKER = String.raw`
import { createRequire } from 'node:module';
import { readFile, access } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
const inputChunks = [];
for await (const chunk of process.stdin) inputChunks.push(Buffer.from(chunk));
const input = Buffer.concat(inputChunks).toString('utf8');
const { root, path, source, cursorOffset } = JSON.parse(input);
const req = createRequire(join(dirname(path), '__bycoda_formatter.cjs'));
const installed = name => { try { return req.resolve(name); } catch { return null; } };
const exists = async path => { try { await access(path); return true; } catch { return false; } };
const tools = { prettier: installed('prettier'), biome: installed('@biomejs/biome/package.json'), oxfmt: installed('oxfmt/package.json') };
let tool;
let ignorePath;
for (let dir = dirname(path);; dir = dirname(dir)) {
  if (!ignorePath && await exists(join(dir, '.prettierignore'))) ignorePath = join(dir, '.prettierignore');
  let pkg = {};
  try { pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')); } catch {}
  const script = pkg.scripts?.format || '';
  // An explicit project format command wins over incidental installed dependencies.
  if (!tool) {
    if (/\boxfmt\b/.test(script)) tool = 'oxfmt';
    else if (/\bbiome\s+(?:format|check)\b/.test(script)) tool = 'biome';
    else if (/\bprettier\b/.test(script)) tool = 'prettier';
    else if (await exists(join(dir, 'biome.json')) || await exists(join(dir, 'biome.jsonc'))) tool = 'biome';
    else if (await exists(join(dir, '.oxfmtrc.json')) || await exists(join(dir, '.oxfmtrc.jsonc'))) tool = 'oxfmt';
    else if (pkg.prettier || (await Promise.all(['.prettierrc', '.prettierrc.json', '.prettierrc.json5', '.prettierrc.js', '.prettierrc.cjs', '.prettierrc.mjs', '.prettierrc.ts', '.prettierrc.cts', '.prettierrc.mts', '.prettierrc.toml', '.prettierrc.yaml', '.prettierrc.yml', 'prettier.config.js', 'prettier.config.cjs', 'prettier.config.mjs', 'prettier.config.ts', 'prettier.config.cts', 'prettier.config.mts'].map(name => exists(join(dir, name))))).some(Boolean)) tool = 'prettier';
  }
  if (relative(root, dir) === '' || dirname(dir) === dir) break;
}
tool ||= ['prettier', 'biome', 'oxfmt'].find(name => tools[name]);
// A configured formatter the project has not installed (no node_modules yet)
// means nothing can format here: skip like a project without one, so Save
// does not warn on every file.
if (!tool || !tools[tool]) { process.stdout.write('null'); }
else if (tool === 'prettier') {
  const imported = await import(pathToFileURL(tools.prettier).href);
  const prettier = imported.default || imported;
  const options = await prettier.resolveConfig(path, { editorconfig: true });
  const plugins = await Promise.all((options?.plugins || []).map(plugin => typeof plugin === 'string' ? pathToFileURL(req.resolve(plugin)).href : plugin));
  const info = await prettier.getFileInfo(path, { ignorePath, plugins });
  if (info.ignored) process.stdout.write(JSON.stringify({ formatted: source, cursorOffset }));
  else if (!info.inferredParser && !options?.parser) process.stdout.write('null');
  else {
    const result = await prettier.formatWithCursor(source, { ...options, plugins, filepath: path, cursorOffset });
    // Prettier also returns internal comment metadata. Keep the public native
    // delivery result exact so a successful format can be recorded/consumed.
    process.stdout.write(JSON.stringify({ formatted: result.formatted, cursorOffset: result.cursorOffset }));
  }
} else {
  const pkg = JSON.parse(await readFile(tools[tool], 'utf8'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[tool];
  const args = tool === 'biome' ? ['format', '--stdin-file-path=' + path] : ['--stdin-filepath', path];
  const result = spawnSync(process.execPath, [join(dirname(tools[tool]), bin), ...args], { cwd: dirname(path), input: source, encoding: 'utf8', windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
  // Oxfmt reports unsupported stdin paths as a dedicated diagnostic, not a syntax failure.
  if (tool === 'oxfmt' && !result.error && result.status !== 0 && !result.stdout && result.stderr.trim() === 'Unsupported file type for stdin-filepath') {
    process.stdout.write('null');
  } else {
    if (result.error || result.status !== 0) throw new Error(result.stderr || result.error?.message || 'Formatting failed');
    process.stdout.write(JSON.stringify({ formatted: result.stdout, cursorOffset: Math.min(cursorOffset, result.stdout.length) }));
  }
}
`;
