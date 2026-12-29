import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { errorText } from "../../../shared/lib/errors";
import {
  EditorDraftRecoveryError,
  hideEditorDraftRecovery,
  listEditorDraftRecovery,
  prepareEditorDraftRestore,
  releaseEditorDraftRestore,
  removeEditorDraftRecovery,
  type EditorDraftRecoveryMetadata,
  type EditorDraftRecoverySource,
  type PreparedEditorDraftRestore,
} from "../../../features/files/data/editorDraftRecovery";

export type EditorDraftRecoveryInventoryError =
  | "transient"
  | "invalid-response"
  | "unsupported"
  | "inventory-changed";

export type EditorDraftRecoveryRowError =
  | "capacity"
  | "memory"
  | "busy-queue"
  | "busy"
  | "stale"
  | "deadline"
  | "failed";

/** Bounded exponential backoff for transient Host startup errors while visible. */
export const STARTUP_RETRY_DELAYS_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;

type Dependencies = {
  enabled?: boolean;
  allowPath: (path: string) => boolean;
  onOpen: (prepared: PreparedEditorDraftRestore) => Promise<void>;
  isTargetOpen: (documentId: string) => boolean;
};

const sourceOf = (row: EditorDraftRecoveryMetadata): EditorDraftRecoverySource => ({
  ownerId: row.ownerId,
  documentId: row.documentId,
  revision: row.revision,
  payloadDigest: row.payloadDigest,
});

export const editorDraftRecoveryKey = (row: EditorDraftRecoverySource) =>
  JSON.stringify([row.ownerId, row.documentId, row.revision, row.payloadDigest]);

function errorCodeOf(failure: unknown): string | null {
  if (failure instanceof EditorDraftRecoveryError) return failure.code;
  if (
    typeof failure === "object" &&
    failure !== null &&
    "code" in failure &&
    typeof (failure as { code?: unknown }).code === "string"
  ) {
    return (failure as { code: string }).code;
  }
  return null;
}

function classifyInventoryError(failure: unknown): EditorDraftRecoveryInventoryError {
  const code = errorCodeOf(failure);
  if (code === "unsupported") return "unsupported";
  if (code === "invalid-request" || code === "invalid-response") return "invalid-response";
  if (code === "deadline") return "transient";
  const text = errorText(failure);
  if (text === "Recovery inventory changed" || text === "Recovery inventory bound exceeded") {
    return "inventory-changed";
  }
  if (/\bunsupported\b|not supported/i.test(text)) return "unsupported";
  if (/invalid[- ]response|invalid[- ]request|malformed/i.test(text)) return "invalid-response";
  return "transient";
}

function capacityKindOf(failure: unknown): "busy" | "memory" | "tabs" | null {
  if (failure instanceof EditorDraftRecoveryError) return failure.capacityKind ?? null;
  if (
    typeof failure === "object" &&
    failure !== null &&
    "capacityKind" in failure &&
    (failure.capacityKind === "busy" ||
      failure.capacityKind === "memory" ||
      failure.capacityKind === "tabs")
  ) {
    return failure.capacityKind;
  }
  return null;
}

function classifyRowError(failure: unknown): EditorDraftRecoveryRowError {
  const code = errorCodeOf(failure);
  if (code === "capacity") {
    const kind = capacityKindOf(failure);
    if (kind === "busy") return "busy-queue";
    if (kind === "memory") return "memory";
    if (kind === "tabs") return "capacity";
    return "memory";
  }
  if (code === "deadline") return "deadline";
  if (code === "stale-owner" || code === "target-conflict") return "stale";
  const text = errorText(failure);
  if (text === "Recovery capacity reached") return "capacity";
  if (text === "Recovery visibility change pending") return "busy";
  if (text === "NATIVE_EDITOR_DRAFT_REVISION_CONFLICT" || /revision conflict/i.test(text)) {
    return "stale";
  }
  return "failed";
}

function isDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/** App-owned intentions survive closing the dialog; Native owns accepted copies. */
export function useEditorDraftRecovery(dependencies: Dependencies) {
  const latest = useRef(dependencies);
  useLayoutEffect(() => {
    latest.current = dependencies;
  });
  const mounted = useRef(false);
  const refreshing = useRef(false);
  const refreshingHidden = useRef(false);
  const hiding = useRef<string | null>(null);
  const intentions = useRef(
    new Map<string, { documentId: string; opened?: boolean; pending?: Promise<void> }>(),
  );
  const [records, setRecords] = useState<readonly EditorDraftRecoveryMetadata[]>([]);
  const [hiddenRecords, setHiddenRecords] = useState<readonly EditorDraftRecoveryMetadata[]>([]);
  const [loading, setLoading] = useState(false);
  const [hiddenLoading, setHiddenLoading] = useState(false);
  const [error, setError] = useState<EditorDraftRecoveryInventoryError | null>(null);
  const [hiddenError, setHiddenError] = useState<EditorDraftRecoveryInventoryError | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [pageVisible, setPageVisible] = useState(isDocumentVisible);
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set());
  const [errorReasons, setErrorReasons] = useState<
    ReadonlyMap<string, EditorDraftRecoveryRowError>
  >(() => new Map());

  const available = isTauri() && dependencies.enabled !== false;

  const setRowError = useCallback((key: string, reason: EditorDraftRecoveryRowError) => {
    setErrorReasons((previous) => {
      if (previous.get(key) === reason) return previous;
      const next = new Map(previous);
      next.set(key, reason);
      return next;
    });
  }, []);

  const clearRowError = useCallback((key: string) => {
    setErrorReasons((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Map(previous);
      next.delete(key);
      return next;
    });
  }, []);

  const loadInventory = useCallback(async (hidden: boolean) => {
    const rows: EditorDraftRecoveryMetadata[] = [];
    const seen = new Set<string>();
    let after: { ownerId: string; documentId: string } | null = null;
    for (let page = 0; page < 16; page++) {
      const result = await listEditorDraftRecovery(
        hidden ? { after, limit: 100, hidden: true } : { after, limit: 100 },
      );
      if (!mounted.current || latest.current.enabled === false) return null;
      for (const record of result.records) {
        const key = JSON.stringify([record.ownerId, record.documentId]);
        if (seen.has(key) || rows.length >= 1024) throw new Error("Recovery inventory changed");
        seen.add(key);
        rows.push(record);
      }
      if (!result.next) return rows;
      after = result.next;
    }
    throw new Error("Recovery inventory bound exceeded");
  }, []);

  const runRefresh = useCallback(
    async (manual: boolean) => {
      if (!available || refreshing.current || hiding.current || !mounted.current) return;
      refreshing.current = true;
      setLoading(true);
      if (manual) setRetryAttempt(0);
      try {
        const rows = await loadInventory(false);
        if (rows && mounted.current) {
          setRecords(rows);
          setError(null);
          setRetryAttempt(0);
        }
      } catch (failure) {
        if (mounted.current) {
          setError(classifyInventoryError(failure));
        }
      } finally {
        refreshing.current = false;
        if (mounted.current) setLoading(false);
      }
    },
    [available, loadInventory],
  );

  const refresh = useCallback(() => runRefresh(true), [runRefresh]);

  const refreshHidden = useCallback(async () => {
    if (!available || refreshingHidden.current || hiding.current || !mounted.current) return;
    refreshingHidden.current = true;
    setHiddenLoading(true);
    try {
      const rows = await loadInventory(true);
      if (rows && mounted.current) {
        setHiddenRecords(rows);
        setHiddenError(null);
      }
    } catch (failure) {
      if (mounted.current) setHiddenError(classifyInventoryError(failure));
    } finally {
      refreshingHidden.current = false;
      if (mounted.current) setHiddenLoading(false);
    }
  }, [available, loadInventory]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- pauses startup retry timers while the document is hidden in the background
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => setPageVisible(isDocumentVisible());
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void Promise.resolve().then(() => runRefresh(false));
    return () => {
      mounted.current = false;
    };
  }, [runRefresh]);

  // The Host can still be starting when the window opens; retry transient startup failures with
  // bounded backoff while the window is visible, and leave manual refresh available afterward.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- retries transient startup inventory failures with bounded backoff while visible
  useEffect(() => {
    if (
      !available ||
      error !== "transient" ||
      records.length > 0 ||
      !pageVisible ||
      retryAttempt >= STARTUP_RETRY_DELAYS_MS.length
    ) {
      return;
    }
    const delay = STARTUP_RETRY_DELAYS_MS[retryAttempt]!;
    const timer = setTimeout(() => {
      setRetryAttempt((attempt) => attempt + 1);
      void runRefresh(false);
    }, delay);
    return () => clearTimeout(timer);
  }, [available, error, records.length, pageVisible, retryAttempt, runRefresh]);

  const restore = useCallback(
    (record: EditorDraftRecoveryMetadata): Promise<void> => {
      if (!available || !mounted.current || !latest.current.allowPath(record.path))
        return Promise.reject(new Error("Recovery path unavailable"));
      const source = sourceOf(record);
      const key = editorDraftRecoveryKey(source);
      if (hiding.current === key) {
        setRowError(key, "busy");
        return Promise.reject(new Error("Recovery visibility change pending"));
      }
      let intention = intentions.current.get(key);
      if (intention?.pending) return intention.pending;
      if (intention?.opened && !latest.current.isTargetOpen(intention.documentId)) {
        intentions.current.delete(key);
        releaseEditorDraftRestore(intention.documentId);
        intention = undefined;
      }
      if (!intention) {
        // Restored tabs that were closed since no longer need their remembered target.
        if (intentions.current.size >= 64)
          for (const [other, value] of intentions.current)
            if (value.opened && !value.pending && !latest.current.isTargetOpen(value.documentId)) {
              intentions.current.delete(other);
              releaseEditorDraftRestore(value.documentId);
            }
        if (intentions.current.size >= 64) {
          setRowError(key, "capacity");
          return Promise.reject(new Error("Recovery capacity reached"));
        }
        intention = { documentId: crypto.randomUUID() };
        intentions.current.set(key, intention);
      }
      setPendingKeys((previous) => new Set(previous).add(key));
      clearRowError(key);
      const accepted = intention;
      accepted.pending = Promise.resolve().then(async () => {
        try {
          if (
            !mounted.current ||
            latest.current.enabled === false ||
            !latest.current.allowPath(record.path)
          )
            throw new Error("Recovery path unavailable");
          const prepared = await prepareEditorDraftRestore(source, {
            documentId: accepted.documentId,
          });
          if (
            !mounted.current ||
            !(latest.current.enabled ?? true) ||
            !latest.current.allowPath(prepared.target.path)
          )
            throw new Error("Recovery path unavailable");
          await latest.current.onOpen(prepared);
          accepted.opened = true;
        } catch (failure) {
          if (mounted.current) {
            if (latest.current.allowPath(record.path)) {
              setRowError(key, classifyRowError(failure));
            } else {
              clearRowError(key);
            }
          }
          throw failure;
        } finally {
          accepted.pending = undefined;
          if (mounted.current)
            setPendingKeys((previous) => {
              const next = new Set(previous);
              next.delete(key);
              return next;
            });
        }
      });
      void accepted.pending.catch(() => {});
      return accepted.pending;
    },
    [available, clearRowError, setRowError],
  );

  const hide = useCallback(
    async (record: EditorDraftRecoveryMetadata) => {
      const source = sourceOf(record);
      const key = editorDraftRecoveryKey(source);
      if (
        !available ||
        !mounted.current ||
        latest.current.enabled === false ||
        !latest.current.allowPath(record.path) ||
        refreshing.current ||
        hiding.current ||
        intentions.current.get(key)?.pending
      )
        throw new Error("Recovery copy unavailable");
      hiding.current = key;
      setPendingKeys((previous) => new Set(previous).add(key));
      try {
        await hideEditorDraftRecovery(source);
        const forgotten = intentions.current.get(key);
        intentions.current.delete(key);
        if (forgotten) releaseEditorDraftRestore(forgotten.documentId);
        if (mounted.current) {
          setRecords((previous) => previous.filter((row) => editorDraftRecoveryKey(row) !== key));
          setHiddenRecords((previous) => [
            record,
            ...previous.filter((row) => editorDraftRecoveryKey(row) !== key),
          ]);
          clearRowError(key);
        }
      } finally {
        hiding.current = null;
        if (mounted.current)
          setPendingKeys((previous) => {
            const next = new Set(previous);
            next.delete(key);
            return next;
          });
      }
    },
    [available, clearRowError],
  );

  const remove = useCallback(
    async (record: EditorDraftRecoveryMetadata) => {
      const source = sourceOf(record);
      const key = editorDraftRecoveryKey(source);
      if (
        !available ||
        !mounted.current ||
        latest.current.enabled === false ||
        !latest.current.allowPath(record.path) ||
        refreshing.current ||
        refreshingHidden.current ||
        hiding.current ||
        intentions.current.get(key)?.pending
      )
        throw new Error("Recovery copy unavailable");
      hiding.current = key;
      setPendingKeys((previous) => new Set(previous).add(key));
      try {
        await removeEditorDraftRecovery(source);
        const forgotten = intentions.current.get(key);
        intentions.current.delete(key);
        if (forgotten) releaseEditorDraftRestore(forgotten.documentId);
        if (mounted.current) {
          setHiddenRecords((previous) =>
            previous.filter((row) => editorDraftRecoveryKey(row) !== key),
          );
          setRecords((previous) => previous.filter((row) => editorDraftRecoveryKey(row) !== key));
          clearRowError(key);
        }
      } finally {
        hiding.current = null;
        if (mounted.current)
          setPendingKeys((previous) => {
            const next = new Set(previous);
            next.delete(key);
            return next;
          });
      }
    },
    [available, clearRowError],
  );

  const visibleHiddenRecords = hiddenRecords.filter((row) => dependencies.allowPath(row.path));
  const errors: ReadonlySet<string> = new Set(errorReasons.keys());
  return {
    available,
    records,
    hiddenRecords: visibleHiddenRecords,
    loading,
    hiddenLoading,
    error,
    hiddenError,
    refresh,
    refreshHidden,
    restore,
    hide,
    remove,
    pendingKeys,
    errors,
    errorReasons,
  };
}
