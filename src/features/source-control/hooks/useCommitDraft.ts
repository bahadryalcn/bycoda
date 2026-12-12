import { gitHeadMessage, type GitDiffIndex } from "../../../platform/tauri/fs";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { useLayoutEffect, useRef } from "react";
import type { HarnessId } from "../../sessions";
import { generateCommitMessage } from "../model/gitTextGeneration";
import { t } from "../../../shared/i18n/git";
import {
  retainGitPanelRuntime,
  setGitFeedback,
  useGitPanelRuntime,
  useGitPanelState,
} from "../model/gitPanelState";
import { useGitGenerationChoice } from "../ui/GitGenerationSettings";

/**
 * The checkout's commit draft: message, amend target and message generation.
 * The checkout runtime owns them, so a draft and a running generation outlive
 * the visible panel.
 */
export function useCommitDraft({
  cwd,
  index,
  textHarness,
  canGenerate,
  fail,
}: {
  cwd: string;
  index: GitDiffIndex | null;
  textHarness?: HarnessId;
  canGenerate: boolean;
  fail: (error: unknown, operation?: string) => void;
}) {
  const runtime = useGitPanelRuntime(cwd);
  const amendOwnerGeneration = useRef(0);
  useLayoutEffect(() => {
    amendOwnerGeneration.current++;
    return () => {
      amendOwnerGeneration.current++;
    };
  }, [runtime]);
  const generateAbortRef = runtime.generateAbort;
  // Generation and staging may outlive/remount the visible panel; the checkout
  // runtime owns both the observed identity and synchronous mutation revision.
  const generationMutation = runtime.generationIndex;
  // Staged files take priority. When none are staged the Host falls back to
  // working tree changes. While staging, ignore unrelated unstaged edits and
  // mixed line counts. Panel staging bumps `version` separately.
  const hasStaged = index?.files.some((file) => file.staged);
  generationMutation.identity = JSON.stringify([
    index?.branch,
    index?.head,
    hasStaged
      ? index?.files.filter((file) => file.staged).map((file) => [file.relative, file.status])
      : index?.files.map((file) => [file.relative, file.status, file.additions, file.deletions]),
  ]);
  // Generating reads the changes without touching the index, so it does not
  // take `busy` and files can be staged while it runs.
  const [generating, setGenerating] = useGitPanelState(cwd, "generating");
  const [storedResult, setGenerationResult] = useGitPanelState(cwd, "generationResult");
  // A suggestion can remain open across staging operations and checkout switches.
  const generationResult =
    storedResult?.source &&
    index &&
    (storedResult.source.identity !== generationMutation.identity ||
      storedResult.source.version !== generationMutation.version)
      ? { ...storedResult, changesUpdated: true }
      : storedResult;
  const [storedMessage, setStoredMessage] = useGitPanelState(cwd, "message");
  const [generationChoice] = useGitGenerationChoice(cwd);
  const [commitGenerationChoice, setCommitGenerationChoice] = useGitGenerationChoice(cwd, "commit");
  const [storedAmendTarget, setStoredAmendTarget] = useGitPanelState(cwd, "amendTarget");
  // An amend belongs to the branch and HEAD it was started on. Once either
  // moves, it and its message no longer apply: they read as cleared here and
  // are dropped from the checkout runtime on the next draft change.
  const staleAmend =
    storedAmendTarget !== null &&
    index !== null &&
    (storedAmendTarget.branch !== index.branch || storedAmendTarget.head !== index.head);
  const message = staleAmend ? "" : storedMessage;
  const amend = storedAmendTarget !== null && !staleAmend;

  const settleStaleAmend = () => {
    if (!staleAmend) return;
    setStoredAmendTarget(null);
    setStoredMessage("");
  };

  const setMessage = (next: string) => {
    if (staleAmend) setStoredAmendTarget(null);
    setStoredMessage(next);
  };

  /** Empties the box and leaves amend mode, after a commit. */
  const clearDraft = () => {
    setStoredMessage("");
    setStoredAmendTarget(null);
    setGenerationResult(null);
  };

  const dismissGenerationResult = () => setGenerationResult(null);
  const useGeneratedMessage = () => {
    if (!generationResult?.suggestion || runtime.state.generationResult !== storedResult) return;
    setMessage(generationResult.suggestion);
    setGenerationResult(generationResult.changesUpdated ? { changesUpdated: true } : null);
  };

  const generate = async (mode: "draft" | "preview" = "draft") => {
    if (
      !canGenerate ||
      generateAbortRef.current ||
      runtime.state.busy === "commit" ||
      runtime.state.busy === "pr"
    )
      return;
    settleStaleAmend();
    const controller = new AbortController();
    const draft = runtime.state.message;
    const amendTarget = runtime.state.amendTarget;
    const context = generationMutation.identity;
    const mutation = generationMutation.version;
    generateAbortRef.current = controller;
    setGenerating(mode);
    setGenerationResult(null);
    setGitFeedback(cwd, null);
    try {
      const choice = commitGenerationChoice ?? generationChoice;
      const generated = choice
        ? await generateCommitMessage(cwd, textHarness, controller.signal, choice)
        : await generateCommitMessage(cwd, textHarness, controller.signal);
      if (!controller.signal.aborted && generateAbortRef.current === controller) {
        if (!generated.trim())
          throw new Error(t("The provider returned an empty commit message. Retry generation."));
        const changesUpdated =
          generationMutation.identity !== context || generationMutation.version !== mutation;
        if (
          mode === "preview" ||
          runtime.state.message !== draft ||
          runtime.state.amendTarget !== amendTarget ||
          (amendTarget !== null && generationMutation.identity !== context)
        ) {
          setGenerationResult({
            changesUpdated,
            suggestion: generated,
            source: { identity: context, version: mutation },
          });
          return;
        }
        setMessage(generated);
        if (changesUpdated) setGenerationResult({ changesUpdated });
      }
    } catch (error) {
      if (controller.signal.aborted || generateAbortRef.current !== controller) return;
      if (mode === "preview") {
        setGenerationResult({
          changesUpdated: false,
          error:
            presentRemoteError(error, { explicit: true }) || t("Couldn’t generate commit message"),
        });
      } else fail(error, "Couldn’t generate commit message");
    } finally {
      if (generateAbortRef.current === controller) {
        generateAbortRef.current = null;
        setGenerating(false);
      }
    }
  };

  const cancelGenerate = () => {
    generateAbortRef.current?.abort();
    generateAbortRef.current = null;
    setGenerating(false);
  };

  const toggleAmend = async () => {
    if (amend) {
      setStoredAmendTarget(null);
      return;
    }
    settleStaleAmend();
    const original = retainGitPanelRuntime(cwd);
    const ownerGeneration = amendOwnerGeneration.current;
    const draft = original.runtime.state.message;
    const target = original.runtime.state.amendTarget;
    const context = original.runtime.generationIndex.identity;
    const mutation = original.runtime.generationIndex.version;
    try {
      const headMessage = await gitHeadMessage(cwd);
      if (amendOwnerGeneration.current !== ownerGeneration) return;
      // The checkout owns the live draft, including edits made while Git reads HEAD.
      if (
        original.runtime.state.amendTarget !== target ||
        original.runtime.generationIndex.identity !== context ||
        original.runtime.generationIndex.version !== mutation
      )
        return;
      if (original.runtime.state.message === draft && !draft.trim()) setStoredMessage(headMessage);
      setStoredAmendTarget({
        branch: index?.branch ?? null,
        head: index?.head ?? null,
      });
    } catch (error) {
      if (amendOwnerGeneration.current === ownerGeneration)
        fail(error, "Couldn’t read commit message");
    } finally {
      original.release();
    }
  };

  return {
    message,
    setMessage,
    generating: !!generating,
    previewing: generating === "preview",
    generationResult,
    dismissGenerationResult,
    useGeneratedMessage,
    amend,
    generationChoice,
    commitGenerationChoice,
    setCommitGenerationChoice,
    generate,
    cancelGenerate,
    toggleAmend,
    clearDraft,
  };
}
