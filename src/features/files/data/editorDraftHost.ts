import { localHostRequest } from "../../connections/public/localHost";

/**
 * The editor draft managers speak a small command set (open, read, put, clear, inventory,
 * hide). The Host keeps the drafts now, one row per document with no owner epochs, so this
 * transport answers each command from the Host's `editorDrafts.*` methods and fills in the
 * fixed owner fields the managers still validate.
 */
type Eol = "lf" | "crlf" | "cr";
type Payload = {
  documentId: string;
  path: string;
  text: string;
  eol: Eol;
  serializedText?: string;
  diskBaseline: string;
  revision: number;
};
type Receipt = {
  documentId: string;
  revision: number;
  payloadDigest: string;
  textDigest: string;
  serializedTextDigest: string;
  baselineDigest: string;
};
type Metadata = Receipt & {
  ownerId: string;
  storeInstance: string;
  windowIncarnation: string;
  windowLabel: string;
  path: string;
  retainedBytes: number;
  state: "retained" | "save-reported";
  saveAckId: string | null;
  updatedAt: number;
};

const STORE_INSTANCE = "00000000-0000-4000-8000-000000000001";
const WINDOW_INCARNATION = "00000000-0000-4000-8000-000000000002";
const WINDOW_LABEL = "host";
const encoder = new TextEncoder();

async function sha(text: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)))]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
let epoch: Promise<string> | undefined;
const ownerEpoch = () => (epoch ??= sha(`${STORE_INSTANCE}:${WINDOW_INCARNATION}`));

/** Field order of the stored draft, which the digests are taken over. */
function ordered(payload: Payload): Payload {
  return {
    documentId: payload.documentId,
    path: payload.path,
    text: payload.text,
    eol: payload.eol,
    ...(payload.serializedText === undefined ? {} : { serializedText: payload.serializedText }),
    diskBaseline: payload.diskBaseline,
    revision: payload.revision,
  };
}
function serializedOf(payload: Payload): string {
  return (
    payload.serializedText ??
    (payload.eol === "lf"
      ? payload.text
      : payload.text.replace(/\n/g, payload.eol === "crlf" ? "\r\n" : "\r"))
  );
}
async function receiptOf(payload: Payload): Promise<Receipt> {
  return {
    documentId: payload.documentId,
    revision: payload.revision,
    payloadDigest: await sha(JSON.stringify(payload)),
    textDigest: await sha(payload.text),
    serializedTextDigest: await sha(serializedOf(payload)),
    baselineDigest: await sha(payload.diskBaseline),
  };
}
async function metadataOf(
  payload: Payload,
  receipt: Receipt,
  state: Metadata["state"],
): Promise<Metadata> {
  const raw = encoder.encode(JSON.stringify(payload)).length;
  return {
    ...receipt,
    ownerId: await ownerEpoch(),
    storeInstance: STORE_INSTANCE,
    windowIncarnation: WINDOW_INCARNATION,
    windowLabel: WINDOW_LABEL,
    path: payload.path,
    retainedBytes:
      raw + encoder.encode(payload.documentId + payload.path + WINDOW_LABEL).length + 512,
    state,
    saveAckId: state === "retained" ? null : crypto.randomUUID(),
    updatedAt: Date.now(),
  };
}
const answer = { version: 1, qualified: false } as const;

/** The last written draft of each open document, so a save report can restate its digests. */
const written = new Map<string, { payload: Payload; receipt: Receipt }>();
/**
 * The draft a save removed from the Host, per document. It keeps answering reads, so an edit whose
 * first write fails afterwards still finds the record it replaces and can be written again.
 */
const saved = new Map<string, { metadata: Metadata; payload: Payload }>();
/** The recovery list explains this refusal as "this copy changed". */
const CONFLICT = "NATIVE_EDITOR_DRAFT_REVISION_CONFLICT";

export async function hostEditorDraftInvoke<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  switch (command) {
    case "native_editor_draft_open":
      return { ...answer, ownerEpoch: await ownerEpoch() } as T;
    case "native_editor_draft_read_current": {
      const { documentId } = args.document as { documentId: string };
      const stored = await localHostRequest<Payload | null>("editorDrafts.read", { documentId });
      if (!stored) return { ...answer, record: saved.get(documentId) ?? null } as T;
      const payload = ordered(stored);
      const receipt = await receiptOf(payload);
      written.set(documentId, { payload, receipt });
      return {
        ...answer,
        record: { metadata: await metadataOf(payload, receipt, "retained"), payload },
      } as T;
    }
    case "native_editor_draft_put": {
      const {
        ownerEpoch: _owner,
        expectedRevision,
        ...rest
      } = args.capture as Payload & {
        ownerEpoch: string;
        expectedRevision: number | null;
      };
      const payload = ordered(rest);
      // A saved document's draft is gone from the Host, which a following edit starts again.
      const expected =
        expectedRevision !== null &&
        saved.get(payload.documentId)?.payload.revision === expectedRevision
          ? null
          : expectedRevision;
      const receipt = await localHostRequest<Receipt>(
        "editorDrafts.put",
        { ...payload, expectedRevision: expected },
        true,
      );
      saved.delete(payload.documentId);
      written.set(payload.documentId, { payload, receipt });
      return { ...answer, record: await metadataOf(payload, receipt, "retained") } as T;
    }
    case "native_editor_draft_clear_saved": {
      const { documentId, revision, payloadDigest, savedTextDigest } = args.saved as {
        documentId: string;
        revision: number;
        payloadDigest: string;
        savedTextDigest: string;
      };
      let last = written.get(documentId);
      if (!last || last.payload.revision !== revision) {
        const stored = await localHostRequest<Payload | null>("editorDrafts.read", { documentId });
        if (!stored) throw new Error("The editor draft is gone.");
        const payload = ordered(stored);
        last = { payload, receipt: await receiptOf(payload) };
      }
      // Only the exact text that reached the disk may leave the Host.
      if (
        last.receipt.revision !== revision ||
        last.receipt.payloadDigest !== payloadDigest ||
        last.receipt.serializedTextDigest !== savedTextDigest
      )
        throw new Error(CONFLICT);
      const { cleared } = await localHostRequest<{ cleared: boolean }>(
        "editorDrafts.clear",
        { documentId, revision },
        true,
      );
      // Nothing removed: either an earlier answer was lost, or the Host holds newer unsaved text.
      if (!cleared && (await localHostRequest<Payload | null>("editorDrafts.read", { documentId })))
        throw new Error(CONFLICT);
      const metadata = await metadataOf(last.payload, last.receipt, "save-reported");
      written.delete(documentId);
      saved.set(documentId, { metadata, payload: last.payload });
      return { ...answer, record: metadata } as T;
    }
    case "native_editor_draft_inventory": {
      const { after, limit } = args.request as {
        after: { ownerId: string; documentId: string } | null;
        limit: number;
      };
      const { drafts } = await localHostRequest<{
        drafts: Array<{
          documentId: string;
          path: string;
          revision: number;
          payloadDigest: string;
          serializedTextDigest: string;
          baselineDigest: string;
          bytes: number;
          updatedAt: number;
        }>;
      }>("editorDrafts.inventory");
      const sorted = drafts
        .filter((draft) => !after || draft.documentId > after.documentId)
        .sort((a, b) => (a.documentId < b.documentId ? -1 : 1));
      const page = sorted.slice(0, limit);
      const owner = await ownerEpoch();
      const records = page.map((draft) => ({
        ownerId: owner,
        storeInstance: STORE_INSTANCE,
        windowIncarnation: WINDOW_INCARNATION,
        windowLabel: WINDOW_LABEL,
        documentId: draft.documentId,
        path: draft.path,
        revision: draft.revision,
        payloadDigest: draft.payloadDigest,
        // The listing never shows the text, so its own digest is not read here. The other two
        // decide whether a copy is unsaved.
        textDigest: draft.payloadDigest,
        serializedTextDigest: draft.serializedTextDigest,
        baselineDigest: draft.baselineDigest,
        retainedBytes: Math.min(Math.max(1, draft.bytes), 4 * 1024 * 1024),
        state: "retained" as const,
        saveAckId: null,
        updatedAt: draft.updatedAt,
      }));
      const last = records[records.length - 1];
      return {
        ...answer,
        records,
        next:
          sorted.length > limit && last ? { ownerId: owner, documentId: last.documentId } : null,
      } as T;
    }
    case "native_editor_draft_read_recovery": {
      const { source } = args.request as { source: { documentId: string } };
      const stored = await localHostRequest<Payload | null>("editorDrafts.read", {
        documentId: source.documentId,
      });
      if (!stored) throw new Error("The editor draft is gone.");
      const payload = ordered(stored);
      const receipt = await receiptOf(payload);
      return {
        ...answer,
        record: { metadata: await metadataOf(payload, receipt, "retained"), payload },
      } as T;
    }
    case "native_editor_draft_hide_recovery": {
      const { documentId, revision, payloadDigest } = args.source as Receipt;
      const { hidden } = await localHostRequest<{ hidden: boolean }>(
        "editorDrafts.hide",
        { documentId, revision, payloadDigest },
        true,
      );
      if (!hidden) throw new Error(CONFLICT);
      return { version: 1 } as T;
    }
    default:
      throw new Error(`Unknown editor draft command: ${command}`);
  }
}
