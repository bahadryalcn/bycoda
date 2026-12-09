import { isMarkdownBlockquotePosition } from "../../sessions/model/quoteDraft";

const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const BLOCKQUOTE_PREFIX = /^ {0,3}>/;
const SKILL_TOKEN = /(^|\s)[/$]([A-Za-z0-9][A-Za-z0-9_.:-]*)(?=\s|$)/g;

type FenceState = { character: string; length: number } | undefined;
type SkillToken = { name: string; start: number; end: number };

function stepFence(fence: FenceState, marker: RegExpExecArray): FenceState {
  const run = marker[1];
  if (!fence) return { character: run[0], length: run.length };
  if (run[0] === fence.character && run.length >= fence.length && !marker[2].trim())
    return undefined;
  return fence;
}

function advanceInlineCode(line: string, limit: number, inline: number): number {
  for (let i = 0; i < limit; i++) {
    if (line[i] === "\\" && !inline) {
      i++;
      continue;
    }
    if (line[i] !== "`") continue;
    let end = i + 1;
    while (end < limit && line[end] === "`") end++;
    const length = end - i;
    if (!inline) inline = length;
    else if (inline === length) inline = 0;
    i = end - 1;
  }
  return inline;
}

/** Shared by prompt expansion and the desktop picker/highlighter. */
export function isSkillInvocationPosition(text: string, at: number): boolean {
  if (isMarkdownBlockquotePosition(text, at)) return false;
  let fence: FenceState;
  let inline = 0;
  let offset = 0;
  for (;;) {
    const newline = text.indexOf("\n", offset);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(offset, lineEnd);
    const marker = FENCE_MARKER.exec(line);
    const targetLine = lineEnd >= at;
    if (targetLine && (fence || marker)) return false;
    if (!fence && !marker) {
      const limit = targetLine ? Math.max(0, at - offset) : line.length;
      if (limit > 0 && line.includes("`")) inline = advanceInlineCode(line, limit, inline);
    }
    if (targetLine) return !inline;
    if (marker) {
      inline = 0;
      fence = stepFence(fence, marker);
    }
    if (newline === -1) break;
    offset = newline + 1;
  }
  return true;
}

export function skillInvocationTokens(text: string): SkillToken[] {
  const iterator = text.matchAll(SKILL_TOKEN);
  const nextCandidate = (): SkillToken | undefined => {
    const next = iterator.next();
    if (next.done) return undefined;
    const match = next.value;
    const start = match.index + match[1].length;
    return { name: match[2], start, end: start + match[2].length + 1 };
  };
  let candidate = nextCandidate();
  if (!candidate) return [];

  const tokens: SkillToken[] = [];
  let fence: FenceState;
  let inline = 0;
  let offset = 0;

  while (candidate) {
    const newline = text.indexOf("\n", offset);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(offset, lineEnd);
    const marker = FENCE_MARKER.exec(line);

    if (fence || marker) {
      while (candidate && candidate.start <= lineEnd) candidate = nextCandidate();
    } else if (candidate.start <= lineEnd) {
      const blockquote = BLOCKQUOTE_PREFIX.test(line);
      if (!line.includes("`")) {
        while (candidate && candidate.start <= lineEnd) {
          if (!blockquote && !inline) tokens.push(candidate);
          candidate = nextCandidate();
        }
      } else {
        for (let i = 0; i < line.length; i++) {
          while (candidate && candidate.start < offset + i) candidate = nextCandidate();
          if (candidate && candidate.start === offset + i) {
            if (!blockquote && !inline) tokens.push(candidate);
            candidate = nextCandidate();
          }
          if (line[i] === "\\" && !inline) {
            i++;
            continue;
          }
          if (line[i] !== "`") continue;
          let end = i + 1;
          while (line[end] === "`") end++;
          const length = end - i;
          if (!inline) inline = length;
          else if (inline === length) inline = 0;
          i = end - 1;
        }
        while (candidate && candidate.start <= lineEnd) candidate = nextCandidate();
      }
    } else if (line.includes("`")) {
      inline = advanceInlineCode(line, line.length, inline);
    }

    if (marker) {
      inline = 0;
      fence = stepFence(fence, marker);
    }
    if (newline === -1) break;
    offset = newline + 1;
  }
  return tokens;
}
