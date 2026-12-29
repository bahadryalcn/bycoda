import {
  EDITOR_DRAFT_CONFLICT,
  EditorDraftsClearParamsSchema,
  EditorDraftsHideParamsSchema,
  EditorDraftsInventoryParamsSchema,
  EditorDraftsPutParamsSchema,
  EditorDraftsReadParamsSchema,
  type EditorDraftPayload,
  type EditorDraftReceipt,
  type EditorDraftsInventoryResult,
} from "../../../src/shared/model/host-contracts/editor-drafts";
import { answerLocalHost } from "./localHost";

export type FixtureDraft = { payload: EditorDraftPayload; hidden: boolean; updatedAt: number };

async function sha(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
const serialized = ({ text, eol, serializedText }: EditorDraftPayload) =>
  serializedText ?? text.replace(/\n/g, eol === "crlf" ? "\r\n" : eol === "cr" ? "\r" : "\n");

/** This computer's Host with the editor draft rules of `host/editor-drafts/editor-drafts.ts`. */
export function createEditorDraftHost(
  hooks: {
    beforeRead?: (documentId: string) => void;
    beforePut?: (payload: EditorDraftPayload) => Promise<void> | void;
    afterPut?: (payload: EditorDraftPayload) => void;
    cleared?: (payload: EditorDraftPayload) => void;
  } = {},
) {
  const rows = new Map<string, FixtureDraft>();
  async function receipt(payload: EditorDraftPayload): Promise<EditorDraftReceipt> {
    return {
      documentId: payload.documentId,
      revision: payload.revision,
      payloadDigest: await sha(JSON.stringify(payload)),
      textDigest: await sha(payload.text),
      serializedTextDigest: await sha(serialized(payload)),
      baselineDigest: await sha(payload.diskBaseline),
    };
  }
  async function answerDrafts(method: string, params: unknown): Promise<unknown> {
    if (method === "editorDrafts.read") {
      const { documentId } = EditorDraftsReadParamsSchema.parse(params);
      hooks.beforeRead?.(documentId);
      return structuredClone(rows.get(documentId)?.payload ?? null);
    }
    if (method === "editorDrafts.put") {
      const { expectedRevision, ...payload } = EditorDraftsPutParamsSchema.parse(params);
      await hooks.beforePut?.(payload);
      const current = rows.get(payload.documentId)?.payload.revision ?? null;
      if (current !== expectedRevision || payload.revision <= (current ?? -1))
        throw new Error(`${EDITOR_DRAFT_CONFLICT}: stored ${current ?? "none"}`);
      rows.set(payload.documentId, { payload, hidden: false, updatedAt: Date.now() });
      hooks.afterPut?.(payload);
      return receipt(payload);
    }
    if (method === "editorDrafts.clear") {
      const { documentId, revision, payloadDigest } = EditorDraftsClearParamsSchema.parse(params);
      const row = rows.get(documentId);
      if (
        !row ||
        row.payload.revision !== revision ||
        (await receipt(row.payload)).payloadDigest !== payloadDigest
      )
        return { cleared: false };
      rows.delete(documentId);
      hooks.cleared?.(row.payload);
      return { cleared: true };
    }
    if (method === "editorDrafts.hide") {
      const wanted = EditorDraftsHideParamsSchema.parse(params);
      const row = rows.get(wanted.documentId);
      if (
        !row ||
        row.payload.revision !== wanted.revision ||
        (await receipt(row.payload)).payloadDigest !== wanted.payloadDigest
      )
        return { hidden: false };
      row.hidden = true;
      return { hidden: true };
    }
    if (method === "editorDrafts.inventory") {
      const { hidden: wantHidden } = EditorDraftsInventoryParamsSchema.parse(params);
      const result: EditorDraftsInventoryResult = { drafts: [] };
      for (const { payload, hidden, updatedAt } of rows.values()) {
        if (Boolean(hidden) !== Boolean(wantHidden)) continue;
        const { payloadDigest, serializedTextDigest, baselineDigest } = await receipt(payload);
        result.drafts.push({
          documentId: payload.documentId,
          path: payload.path,
          revision: payload.revision,
          payloadDigest,
          serializedTextDigest,
          baselineDigest,
          bytes: new TextEncoder().encode(JSON.stringify(payload)).length,
          updatedAt,
        });
      }
      result.drafts.sort((a, b) => b.updatedAt - a.updatedAt);
      return result;
    }
    throw new Error(`Unexpected editor draft method: ${method}`);
  }
  return {
    rows,
    /** The answer to a native command that concerns this computer's Host, or `undefined`. */
    answer(command: string, args: Record<string, unknown> = {}): unknown {
      const method = args.method;
      if (
        command === "remote_request" &&
        typeof method === "string" &&
        method.startsWith("editorDrafts.")
      )
        return answerDrafts(method, args.params);
      return answerLocalHost(command, args);
    },
  };
}
