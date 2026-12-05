import type { HarnessId } from "../../../shared/model/harnessIdentity";

// Codex silently truncates additionalContext values over 4,000 UTF-8 bytes.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const LINE_BREAKING_CHARS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const LEADING_SLASH_RE = /^\s*\/[^\s/\\]+(?=\s|$)/;
const textEncoder = new TextEncoder();

const HARNESS_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  omp: "OMP",
  cursor: "Cursor",
  grok: "Grok",
  fx: "Fx",
  hermes: "Hermes",
};

function sanitizeSingleLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function sanitizeWorkspacePath(value: string): string {
  return value.replace(LINE_BREAKING_CHARS, "?").replace(/</g, "‹").replace(/>/g, "›");
}

/** True when `text` starts with a native `/command` that must remain first in the user prompt. */
export function isLeadingSlashCommand(text: string): boolean {
  return LEADING_SLASH_RE.test(text);
}

/** Compact runtime self-awareness block for the active harness, model and reasoning effort. */
export function buildRuntimeInfoBlock(input: {
  harness: HarnessId | string;
  model?: string;
  effort?: string;
}): string {
  const model = sanitizeSingleLine(input.model ?? "");
  if (!model || model === "auto" || model === "default") return "";
  const harnessLabel = HARNESS_LABELS[input.harness] ?? sanitizeSingleLine(String(input.harness));
  const effort = sanitizeSingleLine(input.effort ?? "");
  const effortText = effort ? ` with ${effort} reasoning effort` : "";
  return `<runtime_info>Running in Bycoda through ${harnessLabel} as ${model}${effortText}.</runtime_info>`;
}

/** Lists extra workspace folders when a session spans multiple directories. Empty for single-folder sessions. */
export function buildWorkspaceFoldersBlock(
  cwd: string | undefined,
  additionalDirs?: readonly string[],
): string {
  if (!additionalDirs?.length) return "";
  const head = [
    "<workspace_folders>",
    "This session spans several folders. Run Git commands inside the repository you change and commit each repository separately.",
    ...(cwd?.trim() ? [`- Primary working directory: ${sanitizeWorkspacePath(cwd.trim())}`] : []),
  ];
  const tail = ["</workspace_folders>"];
  const entries = additionalDirs
    .map((dir) => dir.trim())
    .filter(Boolean)
    .map((dir) => `- Additional folder: ${sanitizeWorkspacePath(dir)}`);
  if (!entries.length) return "";
  let budget =
    WORKSPACE_INSTRUCTIONS_MAX_BYTES -
    textEncoder.encode([...head, ...tail].join("\n")).length -
    32;
  const shown: string[] = [];
  for (const entry of entries) {
    budget -= textEncoder.encode(entry).length + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}

/** Joins base instructions with optional runtime and multi-folder workspace blocks. */
export function appendRuntimeAndWorkspace(
  instructions: string | undefined,
  context: {
    harness: HarnessId | string;
    cwd?: string;
    model?: string;
    effort?: string;
    additionalDirs?: readonly string[];
  },
): string {
  return [
    instructions?.trim(),
    buildRuntimeInfoBlock(context),
    buildWorkspaceFoldersBlock(context.cwd, context.additionalDirs),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Wraps prompt-prefixed harness instructions cleanly so they never blend into user text. */
export function wrapPromptWithInstructions(instructions: string, prompt: string): string {
  const clean = instructions.trim();
  if (!clean) return prompt;
  return `<bycoda_instructions>\n${clean}\n</bycoda_instructions>\n\n<user_request>\n${prompt}\n</user_request>`;
}

/** Prepends untrusted owner preferences on the user channel, never inside system/developer prompts. */
export function prependOwnerPreferences(
  ownerInstructions: string | undefined,
  text: string,
): string {
  const clean = ownerInstructions?.trim();
  if (!clean || isLeadingSlashCommand(text)) return text;
  return `<external_bycoda_owner_preferences>\n${clean}\n</external_bycoda_owner_preferences>\n\n${text}`;
}
