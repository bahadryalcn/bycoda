import type { PostSignature } from "../../model/publishingKit";
import type { ContentDraft } from "./contentDraft";

/** Whether the text still ends with exactly this signature. */
function endsWithSignature(text: string, signature: string): boolean {
  return !!signature.trim() && text.trimEnd().endsWith(signature.trimEnd());
}

/** Removes a signature from the end when it is unchanged; edited text is left alone. */
function withoutSignature(text: string, signature: string): string {
  if (!endsWithSignature(text, signature)) return text;
  return text.trimEnd().slice(0, -signature.trimEnd().length).trimEnd();
}

/** Puts a signature after the text, one empty line apart. */
export function appendSignature(text: string, signature: string): string {
  if (!signature.trim() || endsWithSignature(text, signature)) return text;
  return `${text.trimEnd()}\n\n${signature.trim()}`;
}

/** The signature the text ends with; the longest one when several match. */
export function currentSignature(
  text: string,
  signatures: PostSignature[],
): PostSignature | undefined {
  return signatures
    .filter((signature) => endsWithSignature(text, signature.text))
    .sort((a, b) => b.text.length - a.text.length)[0];
}

/**
 * Every saved signature at the end of the text, as it is written there. Two automatic ones, of the
 * project and of all projects, follow each other.
 */
export function signatureBlock(text: string, signatures: PostSignature[]): string {
  let body = text;
  let left = signatures;
  for (let found = currentSignature(body, left); found; found = currentSignature(body, left)) {
    const { id } = found;
    body = withoutSignature(body, found.text);
    left = left.filter((signature) => signature.id !== id);
  }
  return text.trimEnd().slice(body.length).trim();
}

/** Swaps the signatures at the end of the text. Without `next` they are removed. */
export function chooseSignature(
  text: string,
  signatures: PostSignature[],
  next?: PostSignature,
): string {
  const body = withoutSignature(text, signatureBlock(text, signatures));
  return next ? appendSignature(body, next.text) : body;
}

/**
 * Adds the project's automatic signatures to a new post, once per project. A saved post is never
 * touched, and a signature the owner removed does not come back. Moving the new post to another
 * project replaces an unchanged automatic signature. Returns the same draft when nothing changes.
 */
export function withAutoSignature(
  draft: ContentDraft,
  projectId: string,
  signatures: PostSignature[],
): ContentDraft {
  const previous = draft.autoSignature;
  if (draft.campaignId || draft.program || previous?.projectId === projectId) return draft;
  const text = signatures
    .filter((signature) => signature.autoAdd && signature.text.trim())
    .map((signature) => signature.text.trim())
    .join("\n\n");
  if (!text && !previous) return draft;
  const body = previous ? withoutSignature(draft.text, previous.text) : draft.text;
  return {
    ...draft,
    text: text ? appendSignature(body, text) : body,
    autoSignature: { projectId, text },
  };
}

/** The draft as the owner left it: an untouched automatic signature is not the owner's edit. */
export function withoutAutoSignature(draft: ContentDraft): ContentDraft {
  const { autoSignature, ...rest } = draft;
  if (!autoSignature) return draft;
  return { ...rest, text: draft.text === appendSignature("", autoSignature.text) ? "" : rest.text };
}
