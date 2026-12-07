import type { EditorState } from "@codemirror/state";
import { serializeChatCitation } from "../../sessions/public/quoteDraft";

export type EditorCodeSelection = {
  path: string;
  startLine: number;
  endLine: number;
  text?: string;
};

/** Read the selected range without measuring DOM layout (also used by shortcuts). */
export function editorCodeSelection(state: EditorState, path: string): EditorCodeSelection | null {
  if (state.selection.ranges.length !== 1) return null;
  const selection = state.selection.main;
  const text = selection.empty ? "" : state.sliceDoc(selection.from, selection.to);
  if (!text.trim()) return null;
  return {
    path,
    startLine: state.doc.lineAt(selection.from).number,
    // A selection ending at the next line's start does not include that line.
    endLine: state.doc.lineAt(Math.max(selection.from, selection.to - 1)).number,
    text,
  };
}

/** Turn an editor range into a citation chip + card for the composer, falling back to plain reference when oversized. */
export function formatEditorSelectionCitation(selection: EditorCodeSelection): string {
  const snippet = selection.text?.replace(/\r\n?/g, "\n") ?? "";
  if (snippet.trim()) {
    try {
      return serializeChatCitation({
        version: 1,
        id: crypto.randomUUID(),
        file: {
          path: selection.path,
          line: selection.startLine,
          ...(selection.endLine > selection.startLine ? { endLine: selection.endLine } : {}),
          kind: "context",
        },
        text: snippet,
        comment: "",
      });
    } catch {
      // Oversized selections fall back to the compact path + line range reference.
    }
  }
  return formatEditorSelectionReference(selection);
}

/** Turn an editor range into a compact reference the agent can read on demand. */
export function formatEditorSelectionReference({
  path,
  startLine,
  endLine,
}: EditorCodeSelection): string {
  const file = formatFileReference(path);
  const lines = startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`;
  return `${file} (${lines})`;
}

function formatFileReference(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  if (isMentionablePath(normalized)) return `@${normalized}`;
  return `\`${normalized.replace(/[`\r\n]/g, "'")}\``;
}

function isMentionablePath(path: string): boolean {
  if (!path || path.length > 120 || path.startsWith("/")) return false;
  if (/\s|@|[\u0000-\u001f\u007f-\u009f]/.test(path)) return false;
  return path.split("/").every((part) => part && part !== "." && part !== "..");
}
