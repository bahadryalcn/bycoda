import { useEffect, useRef, useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import { requestDecisionAssist } from "../model/decisionAssistClient";
import {
  DECISION_ASSIST_MIN_CHOICES,
  maskPathsAndEmails,
  prepareDecisionAssistState,
  sanitizeDecisionAssistChoicesWithMeta,
  type DecisionAssistDraft,
  type DecisionAssistResponse,
} from "../model/decisionAssistTypes";

export type DecisionAssistPhase = "idle" | "preview" | "sending" | "result" | "error";

export type UseDecisionAssistOptions<T = unknown> = {
  cwd?: string;
  machineId?: string;
  /** Changing the target identity closes any open dialog and invalidates in-flight requests. */
  scopeKey?: string | number;
  onApply: (choiceId: string, snapshot?: T) => void | Promise<void>;
  /** Allows injecting a custom RPC caller in tests. */
  sendRequest?: typeof requestDecisionAssist;
};

/**
 * Manages user-initiated decision assist: preview & redaction -> explicit send -> explicit apply.
 * Never transmits on mount or applies a choice automatically.
 */
export function useDecisionAssist<T = unknown>({
  cwd,
  machineId,
  scopeKey,
  onApply,
  sendRequest = requestDecisionAssist,
}: UseDecisionAssistOptions<T>) {
  const [phase, setPhase] = useState<DecisionAssistPhase>("idle");
  const [initialDraft, setInitialDraft] = useState<DecisionAssistDraft<T> | null>(null);
  const [draft, setDraft] = useState<DecisionAssistDraft<T> | null>(null);
  const [editedState, setEditedState] = useState("");
  const [baseRedactedCount, setBaseRedactedCount] = useState(0);
  const [initialTruncated, setInitialTruncated] = useState(false);
  const [response, setResponse] = useState<DecisionAssistResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [seenScope, setSeenScope] = useState(scopeKey);

  const aliveRef = useRef(true);
  const requestSeqRef = useRef(0);
  const prevScopeRef = useRef(scopeKey);

  // Synchronously drop open preview/result UI when the owning target (session, task, device, repo) changes.
  if (seenScope !== scopeKey) {
    setSeenScope(scopeKey);
    if (phase !== "idle") {
      setPhase("idle");
      setInitialDraft(null);
      setDraft(null);
      setEditedState("");
      setBaseRedactedCount(0);
      setInitialTruncated(false);
      setResponse(null);
      setError(null);
      setApplying(false);
    }
  }

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tracks unmount so in-flight assist calls ignore stale state updates.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Invalidates in-flight assist requests when the owning target changes.
  useEffect(() => {
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    requestSeqRef.current += 1;
  }, [scopeKey]);

  const openPreview = (nextDraft: DecisionAssistDraft<T>) => {
    requestSeqRef.current += 1;
    const prepared = prepareDecisionAssistState(nextDraft.state);
    try {
      const sanitizedChoices = sanitizeDecisionAssistChoicesWithMeta(nextDraft.choices);
      const totalRedacted =
        (nextDraft.redactedCount ?? 0) + prepared.redactedCount + sanitizedChoices.redactedCount;
      const wasTruncated = Boolean(nextDraft.truncated || prepared.truncated);
      const normalizedDraft: DecisionAssistDraft<T> = {
        ...nextDraft,
        state: prepared.state,
        choices: sanitizedChoices.choices,
        redactedCount: totalRedacted,
        truncated: wasTruncated,
      };
      setInitialDraft(normalizedDraft);
      setDraft(normalizedDraft);
      setEditedState(prepared.state);
      setBaseRedactedCount(totalRedacted);
      setInitialTruncated(wasTruncated);
      setResponse(null);
      setError(null);
      setApplying(false);
      setPhase("preview");
    } catch (cause) {
      const failedDraft: DecisionAssistDraft<T> = { ...nextDraft, choices: {} };
      setInitialDraft(null);
      setDraft(failedDraft);
      setEditedState("");
      setBaseRedactedCount(0);
      setInitialTruncated(false);
      setResponse(null);
      setError(errorText(cause));
      setApplying(false);
      setPhase("error");
    }
  };

  const close = () => {
    requestSeqRef.current += 1;
    setPhase("idle");
    setInitialDraft(null);
    setDraft(null);
    setEditedState("");
    setBaseRedactedCount(0);
    setInitialTruncated(false);
    setResponse(null);
    setError(null);
    setApplying(false);
  };

  const maskPathsAndEmailsInDraft = () => {
    const masked = prepareDecisionAssistState(maskPathsAndEmails(editedState));
    setEditedState(masked.state);
    if (masked.redactedCount > 0) {
      setBaseRedactedCount((count) => count + masked.redactedCount);
    }
    if (draft) {
      try {
        const maskedChoices = Object.fromEntries(
          Object.entries(draft.choices).map(([id, label]) => [id, maskPathsAndEmails(label)]),
        );
        const sanitized = sanitizeDecisionAssistChoicesWithMeta(maskedChoices);
        if (sanitized.redactedCount > 0) {
          setBaseRedactedCount((count) => count + sanitized.redactedCount);
        }
        setDraft({ ...draft, choices: sanitized.choices });
      } catch {
        // Preserve already-sanitized choices if masking emptied a description.
      }
    }
  };

  const resetDraftState = () => {
    const source = initialDraft ?? draft;
    if (!source) return;
    const prepared = prepareDecisionAssistState(source.state);
    setDraft(source);
    setEditedState(prepared.state);
    setBaseRedactedCount((source.redactedCount ?? 0) + prepared.redactedCount);
    setInitialTruncated(Boolean(source.truncated || prepared.truncated));
    setError(null);
  };

  const backToPreview = () => {
    if (!draft || Object.keys(draft.choices).length < DECISION_ASSIST_MIN_CHOICES) return;
    requestSeqRef.current += 1;
    setResponse(null);
    setError(null);
    setApplying(false);
    setPhase("preview");
  };

  const send = async () => {
    if (!draft || phase === "sending") return;
    if (Object.keys(draft.choices).length < DECISION_ASSIST_MIN_CHOICES) return;
    const prepared = prepareDecisionAssistState(editedState);
    if (!prepared.state) return;
    const seq = ++requestSeqRef.current;
    setEditedState(prepared.state);
    if (prepared.redactedCount > 0) {
      setBaseRedactedCount((count) => count + prepared.redactedCount);
    }
    setPhase("sending");
    setError(null);
    setResponse(null);
    try {
      const result = await sendRequest({
        cwd,
        machineId,
        request: {
          kind: draft.kind,
          state: prepared.state,
          choices: draft.choices,
        },
      });
      if (!aliveRef.current || requestSeqRef.current !== seq) return;
      setResponse(result);
      setPhase("result");
    } catch (cause) {
      if (!aliveRef.current || requestSeqRef.current !== seq) return;
      setError(errorText(cause));
      setPhase("error");
    }
  };

  const apply = async () => {
    if (!draft || !response || response.status !== "ok" || !response.choice || applying) return;
    const seq = requestSeqRef.current;
    const picked = response.choice;
    const activeDraft = draft;
    setApplying(true);
    setError(null);
    try {
      await (activeDraft.snapshot !== undefined
        ? onApply(picked, activeDraft.snapshot)
        : onApply(picked));
      if (aliveRef.current && requestSeqRef.current === seq) close();
    } catch (cause) {
      if (aliveRef.current && requestSeqRef.current === seq) {
        setError(errorText(cause));
        setApplying(false);
      }
    }
  };

  const preparedMeta = prepareDecisionAssistState(editedState);
  const redactedCount = baseRedactedCount + preparedMeta.redactedCount;
  const canRetry = Boolean(
    draft && Object.keys(draft.choices).length >= DECISION_ASSIST_MIN_CHOICES && editedState.trim(),
  );

  return {
    phase,
    draft,
    editedState,
    setEditedState,
    redactedCount,
    stateBytes: preparedMeta.rawBytes,
    stateTruncated: initialTruncated || preparedMeta.truncated,
    canRetry,
    response,
    error,
    applying,
    openPreview,
    close,
    backToPreview,
    maskPathsAndEmailsInDraft,
    resetDraftState,
    send,
    apply,
  };
}
