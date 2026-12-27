import { limitSection, parseJsonObject, stringField } from "../../../shared/lib/jsonText";
import { truncateCodeUnits } from "../../../shared/lib/text/truncate";

export type CommitMessage = {
  subject: string;
  body: string;
};

export type PrContent = {
  title: string;
  body: string;
};

const SUBJECT_LIMIT = 72;
const BRANCH_LIMIT = 64;

/** One text request: what to write, the reply fields, the house style and the material to use. */
function gitPrompt(request: {
  task: string;
  fields: Record<string, string>;
  material: Record<string, string>;
}): string {
  const fields = Object.entries(request.fields).map(([name, rule]) => `* "${name}": ${rule}`);
  const material = Object.entries(request.material).map(
    ([heading, content]) => `### ${heading}\n${content}`,
  );
  return [
    request.task,
    `Answer from the material below without using tools. Send back a single JSON object, with no text around it, holding these string fields:\n${fields.join("\n")}`,
    ...material,
  ].join("\n\n");
}

export function buildCommitMessagePrompt(input: {
  branch: string | null;
  stagedSummary: string;
  stagedPatch: string;
}): string {
  return gitPrompt({
    task: "Write the Git commit message for the staged changes.",
    fields: {
      subject: `what the commit does, phrased as a command ("Add", "Fix"), at most ${SUBJECT_LIMIT} characters, without a period at the end. Lead with the change a user or developer would notice most.`,
      body: "a few brief bullets when the subject alone is not enough, otherwise an empty string.",
    },
    material: {
      "Current branch": input.branch ?? "none, HEAD is detached",
      "Changed files": limitSection(input.stagedSummary, 6_000),
      Changes: limitSection(input.stagedPatch, 40_000),
    },
  });
}

export function buildPrContentPrompt(input: {
  baseBranch: string;
  headBranch: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
}): string {
  return gitPrompt({
    task: `Write the title and description of a pull request that merges ${input.headBranch} into ${input.baseBranch}.`,
    fields: {
      title: "one short line that names this change and no other.",
      body: 'Markdown with two sections. "## Summary" lists what changed in brief bullets. "## Testing" lists the checks that were really run, or says "Not run".',
    },
    material: {
      "Commits on the branch": limitSection(input.commitSummary, 12_000),
      "Changed files": limitSection(input.diffSummary, 12_000),
      Changes: limitSection(input.diffPatch, 40_000),
    },
  });
}

export function buildBranchNamePrompt(message: string): string {
  return gitPrompt({
    task: "Name the Git branch for the work requested below.",
    fields: {
      branch:
        "two to six everyday words joined with hyphens that say what the work is, without ticket numbers or other punctuation.",
    },
    material: { Request: limitSection(message, 8_000) },
  });
}

export function parseCommitMessage(raw: string): CommitMessage | null {
  const rec = parseJsonObject(raw);
  if (!rec) return null;
  const subject = sanitizeCommitSubject(
    stringField(rec, "subject") || stringField(rec, "title") || stringField(rec, "message"),
  );
  return subject ? { subject, body: commitBody(rec.body) } : null;
}

/** Models sometimes send the bullets as an array instead of one string. */
function commitBody(value: unknown): string {
  const lines = Array.isArray(value) ? value : [value];
  return lines
    .filter((line) => typeof line === "string")
    .join("\n")
    .trim();
}

export function formatCommitMessage(message: CommitMessage): string {
  return message.body ? `${message.subject}\n\n${message.body}` : message.subject;
}

export function parsePrContent(raw: string): PrContent | null {
  const rec = parseJsonObject(raw);
  const title = rec ? sanitizePrTitle(stringField(rec, "title")) : "";
  return rec && title ? { title, body: stringField(rec, "body").trim() } : null;
}

export function parseBranchName(raw: string): string | null {
  const rec = parseJsonObject(raw);
  return sanitizeBranchFragment(rec ? stringField(rec, "branch") : raw) || null;
}

export function sanitizeCommitSubject(raw: string): string {
  const subject = sanitizePrTitle(raw).replace(/\.+$/, "").trimEnd();
  return truncateCodeUnits(subject, SUBJECT_LIMIT).trimEnd();
}

/** The first line that has text, without the space around it. */
export function sanitizePrTitle(raw: string): string {
  return /\S.*/.exec(raw)?.[0].trimEnd() ?? "";
}

export function sanitizeBranchFragment(raw: string): string {
  const trimEdges = (name: string) => name.replace(/^[/_-]+|[/_-]+$/g, "");
  const name = raw
    .toLowerCase()
    .replace(/['"`]/g, "")
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/([/-])\1+/g, "$1");
  return trimEdges(trimEdges(name).slice(0, BRANCH_LIMIT));
}
