import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useT } from "../../../shared/i18n";
import type { QuestionDraft } from "../model/questionDrafts";
import type { UserQuestionPrompt } from "../model/userQuestion";
import {
  listQuestionAttachmentDrafts,
  questionAttachmentIdentity,
  reconcileQuestionAttachment,
  type QuestionDraftAttachment,
} from "../model/questionAttachments";

export async function reconcileQuestionDraftAttachments(
  prompt: UserQuestionPrompt,
  sessionId: string | undefined,
  scope: string,
  attachments: QuestionDraft["attachments"],
): Promise<Record<string, QuestionDraftAttachment[]>> {
  const entries = await Promise.all(
    Object.entries(attachments ?? {}).map(async ([questionId, files]) => {
      const expected = questionAttachmentIdentity(prompt, questionId);
      const resolved = await Promise.all(
        files.map((file) => {
          if (
            file.questionCustody &&
            (!expected ||
              file.questionCustody.questionId !== expected ||
              file.questionCustody.sessionId !== sessionId ||
              file.questionCustody.scope !== scope)
          )
            return file;
          return reconcileQuestionAttachment(file);
        }),
      );
      return [
        questionId,
        resolved.filter((file): file is QuestionDraftAttachment => file !== null),
      ] as const;
    }),
  );
  return Object.fromEntries(entries);
}

export function useQuestionAttachmentRecovery(
  draft: QuestionDraft,
  busy: boolean,
  update: (change: (current: QuestionDraft) => QuestionDraft) => boolean,
  setError: (message: string | null) => void,
  sessionId: string | undefined,
  scope: string | null,
  prompt: UserQuestionPrompt | undefined,
  setBusy: (value: boolean) => void,
): {
  blocked: boolean;
  reconcileFailed: boolean;
  clearReconcileFailure: () => void;
  retry: () => void;
} {
  const t = useT();
  const [blockedState, setBlockedState] = useState<{ scope: string | null; value: boolean }>({
    scope,
    value: !!sessionId && !!prompt && !!scope,
  });
  const blocked =
    blockedState.scope === scope ? blockedState.value : !!sessionId && !!prompt && !!scope;
  const setBlocked = (value: boolean) => setBlockedState({ scope, value });
  const [reconcileFailedState, setReconcileFailedState] = useState<{
    scope: string | null;
    value: boolean;
  }>({ scope, value: false });
  const reconcileFailed = reconcileFailedState.scope === scope ? reconcileFailedState.value : false;
  const setReconcileFailed = useStableCallback((value: boolean) =>
    setReconcileFailedState({ scope, value }),
  );
  const [attempt, setAttempt] = useState(0);
  const listErrorOwned = useRef(false);
  const reconcileErrorOwned = useRef(false);
  const foreignCustody =
    !!prompt &&
    !!scope &&
    Object.entries(draft.attachments ?? {}).some(([id, files]) =>
      files.some(
        (file) =>
          file.questionCustody &&
          (!sessionId ||
            file.questionCustody.sessionId !== sessionId ||
            file.questionCustody.scope !== scope ||
            file.questionCustody.questionId !== questionAttachmentIdentity(prompt, id)),
      ),
    );
  const foreignCustodyMessage = t(
    "Question attachment ownership cannot be verified. The original draft remains available for recovery.",
  );
  const restoreErrorMessage = t(
    "Could not restore saved attachments for this question. Your draft is kept. Try again.",
  );
  const verifyErrorMessage = t(
    "Could not verify saved attachments for this question. Your draft is kept. Try again.",
  );
  // Effects read the latest callbacks and prompt without re-running when they change.
  const latestUpdate = useStableCallback(update);
  const latestSetError = useStableCallback(setError);
  const latestSetBusy = useStableCallback(setBusy);
  const latestPrompt = useStableCallback(() => prompt);
  const latestRestoreError = useStableCallback(() => restoreErrorMessage);
  const latestVerifyError = useStableCallback(() => verifyErrorMessage);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- surfaces custody verification refusal when foreign attachment metadata is detected
  useEffect(() => {
    if (foreignCustody) latestSetError(foreignCustodyMessage);
  }, [foreignCustody, foreignCustodyMessage, latestSetError]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- recovers saved question attachment drafts from native storage on mount or retry
  useEffect(() => {
    const activePrompt = latestPrompt();
    if (!sessionId || !scope || !activePrompt) return;
    let current = true;
    setBlocked(true);
    latestSetBusy(true);
    void listQuestionAttachmentDrafts(sessionId, scope, activePrompt)
      .then((found) => {
        if (!current) return;
        if (found.length === 0) {
          setBlocked(false);
          if (listErrorOwned.current) {
            listErrorOwned.current = false;
            latestSetError(null);
          }
          return;
        }
        const saved = latestUpdate((latest) => {
          const attachments = { ...latest.attachments };
          for (const item of found) {
            const files = attachments[item.questionId] ?? [];
            if (!files.some((file) => file.id === item.file.id))
              attachments[item.questionId] = [...files, item.file];
          }
          return {
            ...latest,
            attachments,
            ...(found.some((item) => item.retained)
              ? { delivery: "unknown" as const, pendingAction: "answer" as const }
              : {}),
          };
        });
        if (!saved) throw new Error("Question attachment recovery could not retain the draft");
        setBlocked(false);
        if (listErrorOwned.current) {
          listErrorOwned.current = false;
          latestSetError(null);
        }
      })
      .catch(() => {
        if (!current) return;
        listErrorOwned.current = true;
        latestSetError(latestRestoreError());
      })
      .finally(() => {
        if (current) latestSetBusy(false);
      })
      .catch(() => {});
    return () => {
      current = false;
      latestSetBusy(false);
    };
  }, [
    sessionId,
    scope,
    attempt,
    latestPrompt,
    latestSetBusy,
    latestUpdate,
    latestSetError,
    latestRestoreError,
  ]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reconciles custody-tracked question attachments against storage when draft files settle or retry
  useEffect(() => {
    const activePrompt = latestPrompt();
    if (!activePrompt || !scope || busy || blocked) return;
    const hasCustodyAttachments = Object.values(draft.attachments ?? {}).some((files) =>
      files.some((file) => file.questionCustody),
    );
    if (!hasCustodyAttachments) {
      setReconcileFailed(false);
      if (reconcileErrorOwned.current) {
        reconcileErrorOwned.current = false;
        latestSetError(null);
      }
      return;
    }
    let current = true;
    void Promise.all(
      Object.entries(draft.attachments ?? {}).map(async ([questionId, files]) => {
        const expected = questionAttachmentIdentity(activePrompt, questionId);
        const resolved = await Promise.all(
          files.map((file) => {
            if (
              file.questionCustody &&
              (!expected ||
                file.questionCustody.questionId !== expected ||
                file.questionCustody.sessionId !== sessionId ||
                file.questionCustody.scope !== scope)
            )
              return file;
            return reconcileQuestionAttachment(file);
          }),
        );
        return [questionId, files, resolved] as const;
      }),
    )
      .then((entries) => {
        if (!current) return;
        setReconcileFailed(false);
        if (reconcileErrorOwned.current) {
          reconcileErrorOwned.current = false;
          latestSetError(null);
        }
        if (
          !entries.some(([, files, resolved]) =>
            resolved.some((file, index) => file !== files[index]),
          )
        )
          return;
        latestUpdate((latest) => ({
          ...latest,
          attachments: Object.fromEntries(
            entries.map(([id, original, resolved]) => [
              id,
              (latest.attachments?.[id] ?? []).flatMap((file) => {
                const at = original.findIndex((item) => item.id === file.id);
                return at < 0 ? [file] : resolved[at] ? [resolved[at]!] : [];
              }),
            ]),
          ),
        }));
      })
      .catch(() => {
        if (!current) return;
        reconcileErrorOwned.current = true;
        setReconcileFailed(true);
        latestSetError(latestVerifyError());
      });
    return () => {
      current = false;
    };
  }, [
    draft.attachments,
    busy,
    blocked,
    scope,
    sessionId,
    attempt,
    latestPrompt,
    latestUpdate,
    latestSetError,
    latestVerifyError,
    setReconcileFailed,
  ]);
  return {
    blocked: (!!sessionId && !!prompt && !!scope && blocked) || foreignCustody,
    reconcileFailed,
    clearReconcileFailure: () => {
      setReconcileFailed(false);
      if (reconcileErrorOwned.current) {
        reconcileErrorOwned.current = false;
        latestSetError(null);
      }
    },
    retry: () => {
      listErrorOwned.current = false;
      reconcileErrorOwned.current = false;
      setReconcileFailed(false);
      latestSetError(null);
      setAttempt((value) => value + 1);
    },
  };
}
