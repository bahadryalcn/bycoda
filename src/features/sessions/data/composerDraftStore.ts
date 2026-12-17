import { invoke } from "@tauri-apps/api/core";
import { boundDraftSessionIds } from "../../connections/public/connections";
import { localHostRequest } from "../../connections/public/localHost";
import { errorText } from "../../../shared/lib/errors";
import { createStore } from "../../../shared/lib/store";
import type {
  ComposerDraftsListResult,
  ComposerDraftsWriteResult,
} from "../../../shared/model/host-contracts/composer-drafts";
import {
  composerDraftOf,
  composerDraftRevision,
  markUnsentRow,
  resolveUnsentChats,
  restoreComposerDraft,
  subscribeComposerDrafts,
  subscribeUnsentChatClears,
  setComposerDraftSnapshot,
  UNSENT_ROW_PREFIX,
} from "../model/draftCache";
import { attachmentDataMetrics } from "../model/draftFingerprint";
import { draftWritesFree } from "../model/draftHandover";
import {
  COMPOSER_DRAFT_MAX_BYTES,
  composerDraftFingerprint,
  draftEnvelopeFingerprint,
  draftNonTextEnvelopeFingerprint,
  persistableDraft,
  persistableDraftWithBytes,
  restoreDraft,
  settleRestoredDraft,
  type ComposerDraft,
} from "../model/draftPersistence";
import { MAX_PERSISTED_ATTACHMENT_CHARS } from "../model/queuePersistence";
import type { Attachment } from "../model/session";
import { existingPaths, isPersistableId } from "./sessionStore";
import {
  rendererPersistenceDrain,
  type PersistenceScope,
  type PersistenceWork,
} from "./persistenceDrain";

/**
 * Unsent composer text survives a restart. The in-memory cache (draftCache.ts)
 * stays the source of truth while the app runs; this writes it through to the
 * `composer_drafts` table a moment after the last change, and loads it back
 * once at launch, before the first render, so each composer starts from its
 * own draft.
 *
 * SQLite rather than localStorage: it is where the queue already lives (same
 * attachment rules, same quit path), it takes a draft for a blank chat that
 * has no transcript row yet, and it is not subject to the webview's storage
 * quota with pasted images in it.
 */

export const DRAFT_WRITE_DELAY_MS = 500;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
type ScheduledDraft = { wake(): void; promise: Promise<void> };
const scheduled = new Map<string, ScheduledDraft>();
const dirty = new Set<string>();
const inFlight = new Map<string, Promise<void>>();
type HydratedBaseline = {
  kind: "hydrated";
  envelopeFingerprint: string;
  tokens: symbol[];
};

type CompactTextBaseline = {
  token: string;
  text: string;
  nonTextEnvelopeFingerprint: string;
  tokens: symbol[];
};

type WrittenBaseline = string | null | HydratedBaseline;

/**
 * What was last sent for each session, so an unchanged draft is not written twice.
 * A fingerprint (or bounded hydrated token baseline), never the payload: a row can
 * carry megabytes of inline bytes.
 */
const written = new Map<string, WrittenBaseline>();
/**
 * Host-confirmed non-text baselines eligible for compact text-only `textPatch` updates.
 * Holds only opaque tokens and fingerprints, never inline attachment bytes.
 */
const compactTextBaselines = new Map<string, CompactTextBaseline>();
/**
 * Identity token and original `data` reference captured per confirmed Attachment object.
 * WeakMap-keyed on the Attachment so zero bytes are retained once it leaves the cache,
 * while detecting any in-place mutation of `file.data` in O(1).
 */
const confirmedAttachments = new WeakMap<Attachment, { token: symbol; data: string | undefined }>();
/**
 * Reuse produced files across autosaves. Keeps the owned path (custody of the
 * spilled file) and a fingerprint of its bytes, never the bytes themselves.
 */
const spilled = new Map<string, Map<string, { fingerprint: string; path: string }>>();
/** A successful listing establishes absence; a failed read leaves it unknown. */
let listedSessions: Set<string> | null = null;
/** True only once every saved draft is in the cache. A failed read leaves it false. */
let draftsLoaded = false;
const loadState = createStore();
export const subscribeComposerDraftLoadState = loadState.subscribe;
function setDraftsLoaded(loaded: boolean): void {
  if (draftsLoaded === loaded) return;
  draftsLoaded = loaded;
  loadState.notify();
}

/** Whether the saved drafts are known to be in the cache, so an empty cache means no draft. */
export function composerDraftsLoaded(): boolean {
  return draftsLoaded;
}
/** Marks a row whose content differs from the cache, so the next write always goes out. */
const STALE = "stale";
let installed = false;
const persistedListeners = new Set<
  (sessionId: string, attachments: ComposerDraft["attachments"]) => void
>();
export function subscribePersistedComposerDrafts(
  listener: (sessionId: string, attachments: ComposerDraft["attachments"]) => void,
): () => void {
  persistedListeners.add(listener);
  return () => {
    persistedListeners.delete(listener);
  };
}
function notifyPersisted(sessionId: string, snapshot: ComposerDraft) {
  for (const listener of persistedListeners) listener(sessionId, snapshot.attachments);
}

function sameDraft(a: ComposerDraft, b: ComposerDraft): boolean {
  return (
    a.text === b.text &&
    a.mode === b.mode &&
    a.sourceDraftId === b.sourceDraftId &&
    a.sourceDraftDigest === b.sourceDraftDigest &&
    (a.attachments === b.attachments || (!a.attachments.length && !b.attachments.length)) &&
    (a.mcpTags === b.mcpTags || (!a.mcpTags.length && !b.mcpTags.length))
  );
}

type PreparedDraft = {
  draft: ComposerDraft | null;
  fingerprint: string | null;
};

function captureAttachmentTokens(attachments: ComposerDraft["attachments"]): symbol[] {
  return attachments.map((file) => {
    const data = typeof file.data === "string" && file.data.length > 0 ? file.data : undefined;
    const existing = confirmedAttachments.get(file);
    if (existing && existing.data === data) return existing.token;
    const token = Symbol();
    confirmedAttachments.set(file, { token, data });
    return token;
  });
}

function attachmentsMatchTokens(
  tokens: symbol[],
  attachments: ComposerDraft["attachments"],
): boolean {
  if (attachments.length !== tokens.length) return false;
  for (let index = 0; index < tokens.length; index += 1) {
    const current = attachments[index];
    const record = confirmedAttachments.get(current);
    if (!record || record.token !== tokens[index]) return false;
    if (record.data !== undefined) {
      if (current.data !== record.data) return false;
    } else if (typeof current.data === "string" && current.data.length > 0) {
      return false;
    }
  }
  return true;
}

function buildCompactTextBaseline(token: string, snapshot: ComposerDraft): CompactTextBaseline {
  return {
    token,
    text: snapshot.text,
    nonTextEnvelopeFingerprint: draftNonTextEnvelopeFingerprint(snapshot),
    tokens: captureAttachmentTokens(snapshot.attachments),
  };
}

function matchesCompactTextBaseline(
  baseline: CompactTextBaseline,
  snapshot: ComposerDraft,
): boolean {
  return (
    attachmentsMatchTokens(baseline.tokens, snapshot.attachments) &&
    draftNonTextEnvelopeFingerprint(snapshot) === baseline.nonTextEnvelopeFingerprint
  );
}

function isCompactPatchUnsupportedError(error: unknown): boolean {
  const message = errorText(error);
  return (
    message.includes("textPatch") ||
    message.includes("unrecognized_keys") ||
    message.includes("Unrecognized key") ||
    (message.includes("invalid_type") && message.includes('"draft"')) ||
    /unsupported/i.test(message)
  );
}

function hydratedBaselineFor(draft: ComposerDraft): WrittenBaseline | undefined {
  if (!draft.text.trim() && draft.attachments.length === 0 && !draft.sourceDraftId)
    return undefined;
  let hasInlineData = false;
  let inlineChars = 0;
  let canDefer = true;
  for (const file of draft.attachments) {
    if (typeof file.data === "string" && file.data.length > 0) {
      hasInlineData = true;
      inlineChars += file.data.length;
      if (file.path || file.data.length > MAX_PERSISTED_ATTACHMENT_CHARS) {
        canDefer = false;
        break;
      }
    }
  }
  if (!hasInlineData || !canDefer || inlineChars + draft.text.length > COMPOSER_DRAFT_MAX_BYTES) {
    const persistable = persistableDraft(draft);
    return persistable ? composerDraftFingerprint(persistable) : undefined;
  }
  const tokens = captureAttachmentTokens(draft.attachments);
  return {
    kind: "hydrated",
    envelopeFingerprint: draftEnvelopeFingerprint(draft),
    tokens,
  };
}

function matchesHydratedBaselineFast(baseline: HydratedBaseline, snapshot: ComposerDraft): boolean {
  return (
    attachmentsMatchTokens(baseline.tokens, snapshot.attachments) &&
    draftEnvelopeFingerprint(snapshot) === baseline.envelopeFingerprint
  );
}

async function prepareDraft(sessionId: string, snapshot: ComposerDraft): Promise<PreparedDraft> {
  const boundedResult = persistableDraftWithBytes(snapshot);
  if (!boundedResult) {
    spilled.delete(sessionId);
    return { draft: null, fingerprint: null };
  }
  const bounded = boundedResult.draft;
  const files = spilled.get(sessionId) ?? new Map<string, { fingerprint: string; path: string }>();
  for (const id of files.keys()) {
    if (!snapshot.attachments.some((file) => file.id === id)) files.delete(id);
  }
  // Keep the map only while it holds a produced file, so a draft without spills costs nothing.
  if (files.size > 0) spilled.set(sessionId, files);
  else spilled.delete(sessionId);
  // The serializer identifies inline bytes that do not fit the native row.
  // Spill those before persisting; a failed spill rejects the write and keeps
  // the live draft dirty for retry, never claiming that missing bytes were saved.
  const attachments: ComposerDraft["attachments"] = [];
  let didSpill = false;
  for (const [index, file] of snapshot.attachments.entries()) {
    if (!file.data || file.path || !bounded.attachments[index]?.missing) {
      attachments.push(file);
      continue;
    }
    didSpill = true;
    const fingerprint = attachmentDataMetrics(file).fingerprint;
    let produced = files.get(file.id);
    if (produced?.fingerprint !== fingerprint) {
      const path = await invoke<string>("write_attachment", { name: file.name, data: file.data });
      if (typeof path !== "string" || !path)
        throw new Error(`Could not preserve draft attachment: ${file.name}.`);
      produced = { fingerprint, path };
      files.set(file.id, produced);
      spilled.set(sessionId, files);
    }
    attachments.push({ ...file, path: produced.path, data: undefined, missing: undefined });
  }
  const prepared = didSpill
    ? persistableDraftWithBytes({ ...snapshot, attachments })
    : boundedResult;
  if (!prepared) return { draft: null, fingerprint: null };
  if (prepared.bytes > COMPOSER_DRAFT_MAX_BYTES) {
    throw new Error(
      "This draft is too large to save. Reduce its text or attachment metadata and retry.",
    );
  }
  const draft: ComposerDraft =
    prepared.draft.mcpTags.length > 0
      ? { ...prepared.draft, mcpTags: JSON.parse(JSON.stringify(prepared.draft.mcpTags)) }
      : prepared.draft;
  return { draft, fingerprint: composerDraftFingerprint(draft) };
}

/**
 * The row is known absent after a confirmed clear, so the per-session entry
 * is dropped instead of lingering for every conversation ever drafted in. The
 * listing records the absence; without a successful listing the entry stays.
 */
function forgetClearedRow(sessionId: string): void {
  compactTextBaselines.delete(sessionId);
  if (!listedSessions) return;
  written.delete(sessionId);
  listedSessions.delete(sessionId);
}

const failedDrafts = new Set<string>();
const draftPersistence = rendererPersistenceDrain.reuseModuleProducer("composer-drafts", {
  flush: (scope, work) => flushComposerDraftsStrict(scope, work),
  wake: wakeScheduledDrafts,
});

function write(sessionId: string, parent?: PersistenceWork): Promise<void> {
  return draftPersistence
    .run(
      [sessionId],
      "draft",
      async (work) => {
        // A message that just left this composer must be saved before its draft is emptied.
        await draftWritesFree(sessionId);
        const active = inFlight.get(sessionId);
        if (active) {
          await active;
          return write(sessionId, work);
        }
        if (!isPersistableId(sessionId)) return;
        const snapshot = composerDraftOf(sessionId);
        const pending = (async () => {
          const baseline = written.has(sessionId)
            ? written.get(sessionId)
            : listedSessions && !listedSessions.has(sessionId)
              ? null
              : undefined;
          if (
            baseline &&
            typeof baseline === "object" &&
            !failedDrafts.has(sessionId) &&
            matchesHydratedBaselineFast(baseline, snapshot)
          ) {
            notifyPersisted(sessionId, snapshot);
            if (sameDraft(snapshot, composerDraftOf(sessionId))) dirty.delete(sessionId);
            return;
          }
          const compact = !failedDrafts.has(sessionId)
            ? compactTextBaselines.get(sessionId)
            : undefined;
          if (compact && matchesCompactTextBaseline(compact, snapshot)) {
            if (snapshot.text === compact.text) {
              notifyPersisted(sessionId, snapshot);
              if (sameDraft(snapshot, composerDraftOf(sessionId))) dirty.delete(sessionId);
              return;
            }
            if (snapshot.text.length <= COMPOSER_DRAFT_MAX_BYTES) {
              let compactApplied = false;
              let nextCompactToken: string | undefined;
              try {
                const result = await localHostRequest<ComposerDraftsWriteResult | null | undefined>(
                  "composerDrafts.set",
                  {
                    sessionId,
                    textPatch: { text: snapshot.text, baseToken: compact.token },
                  },
                );
                if (result && typeof result === "object" && result.applied === true) {
                  compactApplied = true;
                  if (typeof result.compactTextToken === "string" && result.compactTextToken) {
                    nextCompactToken = result.compactTextToken;
                  }
                } else {
                  compactTextBaselines.delete(sessionId);
                }
              } catch (error: unknown) {
                compactTextBaselines.delete(sessionId);
                if (isCompactPatchUnsupportedError(error)) {
                  compactTextBaselines.clear();
                } else {
                  throw error;
                }
              }
              if (compactApplied) {
                work.confirmRecovery();
                failedDrafts.delete(sessionId);
                if (nextCompactToken) {
                  compactTextBaselines.set(sessionId, {
                    ...compact,
                    token: nextCompactToken,
                    text: snapshot.text,
                  });
                } else {
                  compactTextBaselines.delete(sessionId);
                }
                written.set(sessionId, {
                  kind: "hydrated",
                  envelopeFingerprint: draftEnvelopeFingerprint(snapshot),
                  tokens: compact.tokens,
                });
                notifyPersisted(sessionId, snapshot);
                if (sameDraft(snapshot, composerDraftOf(sessionId))) dirty.delete(sessionId);
                return;
              }
            }
          }
          const { draft, fingerprint } = await prepareDraft(sessionId, snapshot);
          if (baseline === fingerprint && !failedDrafts.has(sessionId)) {
            notifyPersisted(sessionId, snapshot);
            if (sameDraft(snapshot, composerDraftOf(sessionId))) dirty.delete(sessionId);
            return;
          }
          if (draft === null) {
            await localHostRequest("composerDrafts.clear", { sessionId });
            compactTextBaselines.delete(sessionId);
          } else {
            const result = await localHostRequest<ComposerDraftsWriteResult | null | undefined>(
              "composerDrafts.set",
              {
                sessionId,
                draft,
              },
            );
            if (
              result &&
              typeof result === "object" &&
              typeof result.compactTextToken === "string" &&
              result.compactTextToken &&
              snapshot.attachments.length > 0
            ) {
              compactTextBaselines.set(
                sessionId,
                buildCompactTextBaseline(result.compactTextToken, snapshot),
              );
            } else {
              compactTextBaselines.delete(sessionId);
            }
          }
          work.confirmRecovery();
          failedDrafts.delete(sessionId);
          written.set(sessionId, fingerprint);
          if (fingerprint === null) forgetClearedRow(sessionId);
          notifyPersisted(sessionId, snapshot);
          if (sameDraft(snapshot, composerDraftOf(sessionId))) dirty.delete(sessionId);
        })();
        inFlight.set(sessionId, pending);
        try {
          await pending;
        } finally {
          inFlight.delete(sessionId);
        }
      },
      { parent },
    )
    .catch((error: unknown) => {
      compactTextBaselines.delete(sessionId);
      failedDrafts.add(sessionId);
      throw error;
    });
}

function schedule(sessionId: string, work?: PersistenceWork) {
  if (!isPersistableId(sessionId)) return;
  draftPersistence.noteMutation([sessionId], work);
  dirty.add(sessionId);
  let slot = scheduled.get(sessionId);
  if (!slot) {
    let start: (() => void) | undefined;
    let woken = false;
    const accepted: ScheduledDraft = {
      promise: Promise.resolve(),
      wake: () => {
        if (scheduled.get(sessionId) !== accepted) return;
        const timer = timers.get(sessionId);
        if (timer) clearTimeout(timer);
        timers.delete(sessionId);
        scheduled.delete(sessionId);
        woken = true;
        start?.();
      },
    };
    scheduled.set(sessionId, accepted);
    try {
      // Own a descendant now, not an original parent token kept across500ms.
      // Its accepted root survives until the actual spill and native row ACK.
      accepted.promise = draftPersistence.run(
        [sessionId],
        "draft",
        (descendant) =>
          new Promise<void>((resolve, reject) => {
            start = () => {
              // Explicit flush historically starts attachment reads immediately.
              // Wake the actual admitted job synchronously, not a later snapshot.
              try {
                void write(sessionId, descendant).then(resolve, reject);
              } catch (error) {
                reject(error);
              }
            };
            if (woken) start();
          }),
        { parent: work },
      );
    } catch (error) {
      scheduled.delete(sessionId);
      throw error;
    }
    // Autosave remains best effort; explicit flush still receives this failure.
    void accepted.promise.catch(() => {});
    slot = accepted;
  }
  const timer = timers.get(sessionId);
  if (timer) clearTimeout(timer);
  timers.set(sessionId, setTimeout(slot.wake, DRAFT_WRITE_DELAY_MS));
}

function scheduledFor(scope: PersistenceScope): ScheduledDraft[] {
  return [...scheduled]
    .filter(([id]) => scope === "profile" || scope.includes(id))
    .map(([, slot]) => slot);
}

function wakeScheduledDrafts(scope: PersistenceScope): void {
  for (const slot of scheduledFor(scope)) slot.wake();
}

/** Drain scheduled and active writes. Failed drafts remain dirty for retry. */
export async function flushComposerDrafts(): Promise<void> {
  await flushDraftBatch("profile");
}

/** Saves one composer's draft. Another chat's draft cannot make it fail. */
export async function flushComposerDraft(sessionId: string): Promise<void> {
  if (!isPersistableId(sessionId)) throw new Error("This composer's draft cannot be saved.");
  await flushDraftBatch([sessionId]);
}

function flushDraftBatch(scope: PersistenceScope, parent?: PersistenceWork): Promise<void> {
  // Only join slots accepted before this batch. A later slot may be queued
  // behind a new HMR module waiting on this batch; joining it would form a cycle.
  const beforeBatch = scheduledFor(scope);
  for (const slot of beforeBatch) slot.wake();
  // This lease owns the loop's lifetime, not another profile-wide durable
  // intent. Each write owns its exact session's sticky failure/commit receipt.
  // Preserve the caller's rejection without duplicating a child failure onto
  // unrelated sessions in the batch's conservative admission scope.
  return draftPersistence
    .run(
      scope,
      "flush",
      async (work) => {
        try {
          const started = await Promise.allSettled(beforeBatch.map((slot) => slot.promise));
          const failure = started.find((result) => result.status === "rejected");
          if (failure?.status === "rejected") throw failure.reason;
          await flushMatchingDrafts(scope, work);
          return { ok: true as const };
        } catch (error) {
          return { ok: false as const, error };
        }
      },
      { parent },
    )
    .then((result) => {
      if (!result.ok) throw result.error;
    });
}

async function flushMatchingDrafts(scope: PersistenceScope, work?: PersistenceWork): Promise<void> {
  while (true) {
    const pending = [...new Set([...dirty, ...inFlight.keys()])].filter(
      (id) => scope === "profile" || scope.includes(id),
    );
    if (!pending.length) return;
    // Await every write even if one fails, so callers receive a real barrier.
    const results = await Promise.allSettled(pending.map((id) => write(id, work)));
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
}

/** Drains known draft producers only. Mounted composers/native proof are not covered. */
export async function flushComposerDraftsStrict(
  scope: PersistenceScope = "profile",
  current?: PersistenceWork,
): Promise<void> {
  await flushDraftBatch(scope, current);
  await draftPersistence.settle(scope, current);
}

/** Mounted closure/accepted preparation capture; ordinary serializer policy is unchanged. */
export async function persistMountedComposerDraft(
  sessionId: string,
  snapshot: ComposerDraft,
  parent: PersistenceWork,
): Promise<void> {
  if (!isPersistableId(sessionId))
    throw new Error("This composer has no persistable session identity");
  setComposerDraftSnapshot(sessionId, snapshot, parent);
  // A mounted producer can precede hydration/listener installation. Never treat
  // the absence of that listener as an acknowledgement of unpublished bytes.
  dirty.add(sessionId);
  await flushComposerDraftsStrict([sessionId], parent);
}

/** Its owner also knows which messages are still moving out of the chat, so it deletes the rows. */
async function clearUnsentChat(id: string): Promise<void> {
  const owner = await import("../../connections/public/unsentMessageStore");
  await owner.clearUnsentChat(id);
}

function install() {
  if (installed) return;
  installed = true;
  subscribeComposerDrafts(schedule);
  resolveUnsentChats((tabId) => boundDraftSessionIds([tabId]));
  subscribeUnsentChatClears((id) => {
    void clearUnsentChat(id).catch((error: unknown) =>
      console.warn("The unsent messages of a deleted chat could not be removed", error),
    );
  });
  if (typeof window === "undefined") return;
  const flush = () => void flushComposerDrafts().catch(() => {});
  window.addEventListener("blur", flush);
  // Leaving the composer (or any field) settles what was typed in it.
  document.addEventListener("focusout", flush);
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}

const HYDRATION_RETRY_MS = 2_000;
const HYDRATION_RETRY_MAX_MS = 60_000;
let hydrationRetryMs = HYDRATION_RETRY_MS;
let hydrationRetry: ReturnType<typeof setTimeout> | undefined;

function retryHydration(): void {
  if (hydrationRetry) return;
  const delay = hydrationRetryMs;
  hydrationRetryMs = Math.min(delay * 2, HYDRATION_RETRY_MAX_MS);
  hydrationRetry = setTimeout(() => {
    hydrationRetry = undefined;
    void hydrateComposerDrafts().catch((error: unknown) =>
      console.warn("Saved drafts could not be read again", error),
    );
  }, delay);
}

/**
 * Load the saved drafts into the cache and start saving. Best effort: a draft
 * that cannot be read costs that draft, never the launch.
 */
export async function hydrateComposerDrafts(): Promise<void> {
  await draftPersistence.run("profile", "hydration", async (work) => {
    const startedAt = composerDraftRevision();
    listedSessions = null;
    setDraftsLoaded(false);
    try {
      // No time budget: boot keeps its loading shell (with retry) until the saved
      // drafts are in the cache. Resolving early would mount composers on empty
      // drafts and leave `draftsLoaded` false for the life of the window.
      const listed = await draftPersistence.run(
        "profile",
        "draft-list",
        async (read) => {
          const result = await localHostRequest<ComposerDraftsListResult>("composerDrafts.list");
          read.confirmRecovery();
          return result;
        },
        { parent: work },
      );
      const rows = listed?.drafts;
      const compactTokens =
        listed?.compactTextTokens && typeof listed.compactTextTokens === "object"
          ? listed.compactTextTokens
          : undefined;
      if (Array.isArray(rows)) {
        compactTextBaselines.clear();
        listedSessions = new Set(
          rows.flatMap((row) =>
            row && typeof row === "object" && typeof row.sessionId === "string"
              ? [row.sessionId]
              : [],
          ),
        );
        await Promise.all(
          rows.map((row) => {
            const token =
              row && typeof row === "object" && typeof row.sessionId === "string"
                ? compactTokens?.[row.sessionId]
                : undefined;
            return hydrateRow(row, startedAt, work, token);
          }),
        );
        setDraftsLoaded(true);
        work.confirmRecovery();
      }
    } catch (error) {
      work.fail(error);
      // Start with no saved drafts, and read them again until the Host answers: only a
      // later confirmed read clears this profile-wide failure, which otherwise fails every
      // draft checkpoint for the life of the window.
      retryHydration();
      install();
      return;
    }
    hydrationRetryMs = HYDRATION_RETRY_MS;
    clearTimeout(hydrationRetry);
    hydrationRetry = undefined;
    install();
  });
}

async function hydrateRow(
  row: unknown,
  startedAt: number,
  parent?: PersistenceWork,
  compactToken?: string,
): Promise<void> {
  if (!row || typeof row !== "object") return;
  const { sessionId, draft } = row as { sessionId?: unknown; draft?: unknown };
  if (typeof sessionId === "string" && sessionId.startsWith(UNSENT_ROW_PREFIX))
    return markUnsentRow(sessionId, true);
  if (typeof sessionId !== "string" || !isPersistableId(sessionId)) return;
  await draftPersistence.run(
    [sessionId],
    "draft-hydration",
    async (work) => {
      const restored = restoreDraft(draft);
      if (!restored) return;
      const settled = await settleRestoredDraft(restored, existingPaths).catch((error: unknown) => {
        work.fail(error);
        return { draft: restored, dropped: [] as string[] };
      });
      if (!settled) return;
      if (
        restoreComposerDraft(
          sessionId,
          { ...settled.draft, droppedAttachments: settled.dropped },
          startedAt,
          work,
        )
      ) {
        if (settled.dropped.length > 0) {
          // The row still holds the dropped attachments: replace it, even if
          // nothing is left of the draft.
          written.set(sessionId, STALE);
          compactTextBaselines.delete(sessionId);
          schedule(sessionId, work);
        } else {
          // What is on disk is what was just loaded; the next change replaces it.
          const current = composerDraftOf(sessionId);
          const baseline = hydratedBaselineFor(current);
          if (baseline !== undefined) written.set(sessionId, baseline);
          if (typeof compactToken === "string" && compactToken && current.attachments.length > 0) {
            compactTextBaselines.set(sessionId, buildCompactTextBaseline(compactToken, current));
          } else {
            compactTextBaselines.delete(sessionId);
          }
        }
      }
      work.confirmRecovery();
    },
    { parent },
  );
}
