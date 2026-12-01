import {
  attachmentDraftTokens,
  attachmentTokens,
  compactAttachmentDraftTokens,
  findTokens,
  rewriteTokenMatches,
} from "./attachmentTokens";
import {
  chatCitationToken,
  extractChatCitations,
  withChatCitations,
  type ComposerCitation,
} from "./chatCitation";
import { findCitationTokens } from "./citationTokens";
import type { LastTurnRecall } from "./editLastTurn";
import type { Attachment } from "./session";

function sameFile(a: Attachment, b: Attachment): boolean {
  if (a.kind !== b.kind) return false;
  return (
    a.id === b.id ||
    (!!a.path &&
      a.path === b.path &&
      a.hostEnvironmentId === b.hostEnvironmentId &&
      !a.missing === !b.missing)
  );
}

/** Adds one message's files that no earlier message has, and returns where each one is. */
function placeFiles(all: Attachment[], files: readonly Attachment[]): number[] {
  const earlier = all.length;
  return files.map((file) => {
    const at = all.findIndex((item, index) => index < earlier && sameFile(item, file));
    if (at < 0) return all.push(file) - 1;
    const kept = all[at];
    // The available copy wins. The name and size stay, because the earlier text's tokens use them.
    if (kept.missing && !file.missing) all[at] = { ...file, name: kept.name, size: kept.size };
    return at;
  });
}

/** Like `placeFiles`. An edited copy under the same id is another citation and gets its own id. */
function placeCitations(all: ComposerCitation[], citations: readonly ComposerCitation[]): number[] {
  const earlier = all.slice();
  return citations.map((citation) => {
    const at = earlier.findIndex((item) => item.id === citation.id);
    if (at < 0) return all.push(citation) - 1;
    if (JSON.stringify(earlier[at]) === JSON.stringify(citation)) return at;
    return all.push({ ...citation, id: crypto.randomUUID() }) - 1;
  });
}

/**
 * Several stored messages as one, in order, with an empty line between their texts. Every message
 * numbers its own `[image1]`, `[file1]` and `[quote1]`, so the tokens are renumbered and still
 * name their own item. An item that an earlier message has is not added again. Nothing else is
 * left out, not even above the file limit: sending checks that limit. The first message's text
 * never changes.
 */
export function joinMessages(messages: readonly LastTurnRecall[]): LastTurnRecall {
  const attachments: Attachment[] = [];
  const citations: ComposerCitation[] = [];
  const texts: string[] = [];
  messages.forEach((message, position) => {
    const own = extractChatCitations(message.text);
    const files = message.attachments;
    const fileAt = placeFiles(attachments, files);
    const citationAt = placeCitations(citations, own.citations);
    let text = own.text;
    if (position > 0) {
      const ownDrafts = attachmentDraftTokens(files);
      const drafts = attachmentDraftTokens(attachments);
      const compact = attachmentTokens(attachments);
      text = rewriteTokenMatches(text, findTokens(text, files), ({ token, index }) => {
        const at = fileAt[index];
        if (token === ownDrafts[index]) return drafts[at];
        // A named reference goes by the file's id, not by its number.
        const named = token.includes("; ref=") && attachments[at].id === files[index].id;
        return named ? token : compact[at];
      });
      text = rewriteTokenMatches(
        text,
        findCitationTokens(text, own.citations.length),
        ({ index }) => chatCitationToken(citationAt[index]),
      );
    }
    if (text.trim()) texts.push(text);
  });
  return { text: withChatCitations(texts.join("\n\n"), citations), attachments };
}

/**
 * A message that returns to a composer, followed by what the composer already holds. When that is
 * the same message (it returned before and was not changed), it is not added a second time.
 */
export function joinReturnedMessage(
  returned: LastTurnRecall,
  draft: LastTurnRecall,
): LastTurnRecall {
  const joined = joinMessages([returned, draft]);
  const same =
    returned.attachments.length === draft.attachments.length &&
    returned.attachments.every((file, index) => sameFile(file, draft.attachments[index])) &&
    compactAttachmentDraftTokens(returned.text, returned.attachments) ===
      compactAttachmentDraftTokens(draft.text, draft.attachments);
  return same ? { text: returned.text, attachments: joined.attachments } : joined;
}
