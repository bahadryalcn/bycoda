import type { Block } from "./session";
import {
  CUSTOM_OPTION_ID,
  type UserQuestion,
  type UserQuestionPrompt,
  type UserQuestionReply,
} from "../../../shared/model/userQuestion";
export { CUSTOM_OPTION_ID };

export type InlineChoiceOption = {
  /** Short badge label such as "1", "2", or "A". */
  index: string;
  /** Primary scannable option title. */
  title: string;
  /** Optional secondary explanation split after an em-dash or trailing parenthetical. */
  description?: string;
  /** True when the option was marked Recommended / Önerilen. */
  recommended: boolean;
  /** Clean text inserted or submitted when the user picks this option. */
  insertText: string;
};

export type ExtractedInlineChoices = {
  body: string;
  options: InlineChoiceOption[];
};

const BRACKETED_OPTION = /^\s*(?:[-*+]\s+)?\[([1-9]\d?|[A-Ha-h])\]\s+(.+)$/;
// Valid lists have 2..8 sequential numeric or alphabetic items, so the final option line is never [1]/[A].
const LAST_BRACKETED_OPTION = /^\s*(?:[-*+]\s+)?\[(?:[2-8]|[B-Hb-h])\]\s+\S/;
const RECOMMENDED_PREFIX = /^(?:\*\*)?\((Recommended|Önerilen)\)(?:\*\*)?\s*[:\-–—]?\s*/i;
const RECOMMENDED_SUFFIX = /\s*(?:\*\*)?\((Recommended|Önerilen)\)(?:\*\*)?\s*$/i;
const TRAILING_PAREN = /^(.+?)\s+\(([^()]{10,})\)\s*$/;

function stripOuterEmphasis(text: string): string {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith("**") && trimmed.endsWith("**") && trimmed.length > 4) ||
    (trimmed.startsWith("__") && trimmed.endsWith("__") && trimmed.length > 4)
  ) {
    return trimmed.slice(2, -2).trim();
  }
  return trimmed;
}

function splitTitleAndDescription(raw: string): { title: string; description?: string } {
  const dashMatch = /\s+[—–]\s+/.exec(raw);
  if (dashMatch && dashMatch.index > 0) {
    const title = stripOuterEmphasis(raw.slice(0, dashMatch.index));
    const description = raw.slice(dashMatch.index + dashMatch[0].length).trim();
    if (title && description) return { title, description };
  }
  const colonMatch = /^\*\*([^*]+?)\*\*\s*:\s+(.+)$/.exec(raw);
  if (colonMatch) {
    return { title: colonMatch[1]!.trim(), description: colonMatch[2]!.trim() };
  }
  const parenMatch = TRAILING_PAREN.exec(raw);
  if (parenMatch) {
    const title = stripOuterEmphasis(parenMatch[1]!);
    const description = parenMatch[2]!.trim();
    if (title.length >= 6 && description.length >= 10) return { title, description };
  }
  return { title: stripOuterEmphasis(raw) };
}

function parseBracketedOption(line: string): InlineChoiceOption | null {
  const match = BRACKETED_OPTION.exec(line);
  if (!match) return null;
  const index = match[1]!.toUpperCase();
  let rest = match[2]!.trim();
  let recommended = false;
  if (RECOMMENDED_PREFIX.test(rest)) {
    recommended = true;
    rest = rest.replace(RECOMMENDED_PREFIX, "").trim();
  } else if (RECOMMENDED_SUFFIX.test(rest)) {
    recommended = true;
    rest = rest.replace(RECOMMENDED_SUFFIX, "").trim();
  }
  if (!rest) return null;
  const { title, description } = splitTitleAndDescription(rest);
  if (!title) return null;
  return {
    index,
    title,
    description,
    recommended,
    insertText: `${index}. ${title}`,
  };
}

/**
 * Returns the last non-blank line when at least one line precedes it (two lines minimum are
 * needed for a trailing choice list), scanning from the end without splitting the full document.
 */
function lastTrailingLine(markdown: string): string | null {
  let lineEnd = markdown.length;
  let lineStart = lineEnd > 0 ? markdown.lastIndexOf("\n", lineEnd - 1) + 1 : 0;
  while (lineStart > 0 && markdown.slice(lineStart, lineEnd).trim() === "") {
    lineEnd = lineStart - 1;
    lineStart = lineEnd > 0 ? markdown.lastIndexOf("\n", lineEnd - 1) + 1 : 0;
  }
  if (lineStart === 0) return null;
  return lineEnd > lineStart && markdown.charCodeAt(lineEnd - 1) === 13
    ? markdown.slice(lineStart, lineEnd - 1)
    : markdown.slice(lineStart, lineEnd);
}

/**
 * Extracts a trailing bracketed choice list (e.g. `- [1] (Recommended) ...` / `- [2] ...`) from a
 * completed assistant reply so the composer can offer unified radio choices with notes, dictation
 * and attachments. Never extracts from inside a fenced code block or mid-document lists.
 */
export function extractTrailingChoiceOptions(markdown: string): ExtractedInlineChoices | null {
  if (!markdown) return null;
  const lastLine = lastTrailingLine(markdown);
  if (!lastLine || !LAST_BRACKETED_OPTION.test(lastLine)) return null;
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  // Skip trailing blank lines.
  let end = lines.length - 1;
  while (end >= 0 && lines[end]!.trim() === "") end--;
  if (end < 1) return null;

  // Walk backward collecting contiguous bracketed option lines (allowing single blank lines between them).
  const collected: InlineChoiceOption[] = [];
  let cursor = end;
  let firstOptionLine = -1;
  while (cursor >= 0) {
    const line = lines[cursor]!;
    if (line.trim() === "") {
      if (collected.length > 0 && cursor > 0 && parseBracketedOption(lines[cursor - 1]!)) {
        cursor--;
        continue;
      }
      break;
    }
    const parsed = parseBracketedOption(line);
    if (!parsed) break;
    collected.unshift(parsed);
    firstOptionLine = cursor;
    cursor--;
  }

  if (collected.length < 2 || collected.length > 8 || firstOptionLine < 0) return null;

  // Ensure the preceding body does not leave an unclosed fenced code block.
  const bodyLines = lines.slice(0, firstOptionLine);
  let openFence = false;
  for (const line of bodyLines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) openFence = !openFence;
  }
  if (openFence) return null;

  // Verify sequential numbering (1..N) or lettering (A..H) so arbitrary bracketed refs don't match.
  const numeric = collected.every((opt, i) => opt.index === String(i + 1));
  const alphabetic = collected.every(
    (opt, i) => opt.index === String.fromCharCode("A".charCodeAt(0) + i),
  );
  if (!numeric && !alphabetic) return null;

  const body = bodyLines.join("\n").trimEnd();
  return { body, options: collected };
}

export type LatestInlineChoices = {
  blockId: string;
  sourceText: string;
  body: string;
  options: readonly InlineChoiceOption[];
  questions?: InlineQuestionSet;
};

export type InlineQuestionSet = {
  body: string;
  groups: { prompt: string; options: InlineChoiceOption[] }[];
};

// Some providers finish ask_question by printing several independent lists.
// Only consume complete question/list pairs at the end of a settled reply.
export function inlineQuestionSet(last: ExtractedInlineChoices): InlineQuestionSet | undefined {
  const groups: InlineQuestionSet["groups"] = [];
  let current: ExtractedInlineChoices | null = last;
  let body = last.body;
  while (current && groups.length < 12) {
    const start = current.body.lastIndexOf("\n") + 1;
    const prompt = stripOuterEmphasis(current.body.slice(start));
    if (!/[?？]$/.test(prompt)) break;
    groups.unshift({ prompt, options: current.options });
    body = current.body.slice(0, start).trimEnd();
    const previous = body.lastIndexOf("\n") + 1;
    if (stripOuterEmphasis(body.slice(previous)) === prompt)
      body = body.slice(0, previous).trimEnd();
    current = extractTrailingChoiceOptions(body);
  }
  return groups.length ? { body, groups } : undefined;
}

/** Local presentation only. The source block owns the draft and has no Host request to answer. */
export function inlineQuestionPrompt(
  blockId: string,
  { groups }: InlineQuestionSet,
  recommendation?: string,
): UserQuestionPrompt {
  return {
    requestId: -1,
    occurrenceId: `inline:${blockId}`,
    callId: `inline:${blockId}`,
    questions: groups.map(({ prompt, options }, i) => ({
      id: String(i + 1),
      prompt,
      multiSelect: false,
      allowCustom: true,
      options: options.map(({ index, title, description, recommended }) => ({
        id: index,
        label: recommended && recommendation ? `${title} (${recommendation})` : title,
        description,
        literal: true,
      })),
    })),
  };
}

/** Repeated option numbers need their question number. Keep qualifying details in the draft. */
export function inlineAnswerText({ groups }: InlineQuestionSet, reply: UserQuestionReply): string {
  if (reply.kind === "skipped") return "";
  const answers: string[] = [];
  for (const [i, group] of groups.entries()) {
    const id = String(i + 1);
    const pick = reply.answers[id]?.[0];
    if (!pick || pick === CUSTOM_OPTION_ID) {
      const value = reply.custom?.[id]?.trim();
      if (!value) return "";
      answers.push(`${i + 1}) ${value}`);
      continue;
    }
    const option = group.options.find((item) => item.index === pick);
    if (!option) return "";
    const detail = option.description ? ` — ${option.description}` : "";
    answers.push(`${i + 1}) [${option.index}] ${option.title}${detail}`);
    const note = reply.notes?.[id]?.trim();
    if (note) answers.push(note);
  }
  return answers.join("\n");
}

export type InlineQuestionAnswerEntry = { prompt: string; answers: string[] };

/**
 * Matches a user reply produced by `inlineAnswerText` against the printed question set
 * immediately preceding it. Returns structured question/answer pairs only when every
 * question 1..N is answered in order; arbitrary user messages return null.
 */
export function parseInlineQuestionAnswers(
  { groups }: InlineQuestionSet,
  text: string,
): InlineQuestionAnswerEntry[] | null {
  if (!groups.length || !text.startsWith("1) ")) return null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const buckets: { first: string; extra: string[] }[] = [];
  for (const line of lines) {
    const nextNumber = buckets.length + 1;
    const prefix = `${nextNumber}) `;
    if (line.startsWith(prefix)) {
      buckets.push({ first: line.slice(prefix.length), extra: [] });
      continue;
    }
    if (!buckets.length) return null;
    buckets[buckets.length - 1]!.extra.push(line);
  }
  if (buckets.length !== groups.length) return null;
  const result: InlineQuestionAnswerEntry[] = [];
  for (const [i, group] of groups.entries()) {
    const bucket = buckets[i]!;
    const first = bucket.first.trim();
    const extra = bucket.extra.join("\n").trim();
    if (!first) return null;
    const matchedOption = group.options.find((option) => {
      const detail = option.description ? ` — ${option.description}` : "";
      const full = `[${option.index}] ${option.title}${detail}`;
      const short = `[${option.index}] ${option.title}`;
      return first === full || first === short;
    });
    if (matchedOption) {
      const detail = matchedOption.description ? ` — ${matchedOption.description}` : "";
      const primary = `${matchedOption.title}${detail}`;
      result.push({
        prompt: group.prompt,
        answers: extra ? [primary, extra] : [primary],
      });
    } else {
      const custom = extra ? `${first}\n${extra}` : first;
      result.push({
        prompt: group.prompt,
        answers: [custom],
      });
    }
  }
  return result;
}

type ProjectedInlineAnswer = { assistant: Block; user: Block };
// Keeps projected block object identities stable across renders for unchanged settled turns.
const projectedInlineAnswerCache = new WeakMap<
  Block,
  WeakMap<Block, ProjectedInlineAnswer | null>
>();

function projectAnsweredInlineQuestion(
  assistant: Block,
  user: Block,
): ProjectedInlineAnswer | null {
  let byUser = projectedInlineAnswerCache.get(assistant);
  if (byUser?.has(user)) return byUser.get(user) ?? null;
  const list = extractTrailingChoiceOptions(assistant.text);
  const questions = list ? inlineQuestionSet(list) : undefined;
  const answers = questions ? parseInlineQuestionAnswers(questions, user.text) : null;
  const projected =
    questions && answers
      ? {
          assistant: { ...assistant, text: questions.body },
          user: { ...user, questionAnswers: answers },
        }
      : null;
  if (!byUser) {
    byUser = new WeakMap();
    projectedInlineAnswerCache.set(assistant, byUser);
  }
  byUser.set(user, projected);
  return projected;
}

// Display only. Keep the stored transcript intact and never cross a turn boundary.
export function withoutQuestionEcho(
  blocks: Block[],
  pending?: { questions: readonly Pick<UserQuestion, "prompt" | "options">[] } | null,
  inline?: LatestInlineChoices | "streaming" | null,
): Block[] {
  let visible: Block[] | null = null;
  // Pair completed printed-question replies with the preceding assistant block so the
  // transcript renders an answered QuestionAnswerCard instead of raw bullets + numbered text.
  for (let i = 1; i < blocks.length; i++) {
    const user = blocks[i]!;
    if (
      user.role !== "user" ||
      user.questionAnswers?.length ||
      user.draft ||
      user.internal ||
      user.remoteContent ||
      user.author ||
      !user.text.startsWith("1) ")
    ) {
      continue;
    }
    for (let j = i - 1; j >= 0; j--) {
      const candidate = blocks[j]!;
      if (candidate.role === "user" || candidate.role === "system" || candidate.role === "handoff")
        break;
      if (candidate.role !== "assistant") continue;
      if (candidate.streaming || candidate.remoteContent || !candidate.text.includes("[")) break;
      const projected = projectAnsweredInlineQuestion(candidate, user);
      if (projected) {
        if (!visible) visible = blocks.slice();
        visible[j] = projected.assistant;
        visible[i] = projected.user;
      }
      break;
    }
  }

  const base = visible ?? blocks;
  if (!pending?.questions.length && !inline) return base;
  for (let i = base.length - 1; i >= 0; i--) {
    const block = base[i]!;
    if (block.role === "user" || block.role === "system" || block.role === "handoff") break;
    if (block.role !== "assistant") continue;
    if (!pending?.questions.length) {
      // A provider can print the entire questionnaire before the turn settles.
      // Only hide complete groups in that gap. Never make streamed choices actionable.
      if (!inline || block.remoteContent || !block.text) return base;
      let body: string | undefined;
      if (inline === "streaming") {
        const list = extractTrailingChoiceOptions(block.text);
        body = list ? inlineQuestionSet(list)?.body : undefined;
        if (body === undefined) return base;
      } else {
        if (block.id !== inline.blockId || block.text !== inline.sourceText) return base;
        body = inline.body;
      }
      const next = visible ?? blocks.slice();
      next[i] = { ...block, text: body };
      return next;
    }
    if (
      block.streaming ||
      block.remoteContent ||
      !block.text ||
      /^(?:\s*)(?:```|~~~)/m.test(block.text)
    )
      break;
    let body = block.text.trimEnd();
    for (let j = pending.questions.length - 1; j >= 0; j--) {
      const question = pending.questions[j]!;
      const list = extractTrailingChoiceOptions(body);
      const prefix = list?.body ?? body;
      const start = prefix.lastIndexOf("\n") + 1;
      if (stripOuterEmphasis(prefix.slice(start)) !== question.prompt.trim()) return base;
      if (
        list &&
        (list.options.length !== question.options.length ||
          list.options.some((item, k) => {
            const option = question.options[k]!;
            return (
              item.title !== option.label.trim() ||
              (item.description ?? "") !== (option.description?.trim() ?? "")
            );
          }))
      )
        return base;
      body = prefix.slice(0, start).trimEnd();
    }
    const next = visible ?? blocks.slice();
    next[i] = { ...block, text: body };
    return next;
  }
  return base;
}

/**
 * Finds trailing bracketed choice options on the latest completed assistant block when no user
 * message, system notice, or handoff has followed it yet.
 */
export function latestTrailingChoices(blocks: readonly Block[]): LatestInlineChoices | null {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (block.role === "user" || block.role === "system" || block.role === "handoff") {
      return null;
    }
    if (block.role !== "assistant") continue;
    if (block.streaming || block.remoteContent || !block.text) return null;
    const choices = extractTrailingChoiceOptions(block.text);
    if (!choices) return null;
    const questions = inlineQuestionSet(choices);
    return {
      blockId: block.id,
      sourceText: block.text,
      body: questions?.body ?? choices.body,
      options: choices.options,
      questions,
    };
  }
  return null;
}

export function sameLatestInlineChoices(
  previous: LatestInlineChoices | null,
  next: LatestInlineChoices | null,
): boolean {
  if (!previous || !next) return previous === next;
  return previous.blockId === next.blockId && previous.sourceText === next.sourceText;
}

/** Combines a chosen option with any optional note typed or dictated in the composer. */
export function composeChoiceMessage(option: InlineChoiceOption, note: string): string {
  const trimmed = note.trim();
  return trimmed ? `${option.insertText}\n${note}` : option.insertText;
}
