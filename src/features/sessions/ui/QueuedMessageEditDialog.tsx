import { errorText } from "../../../shared/lib/errors";
import { describeRemoteError } from "../../connections/public/remoteFailure";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Text } from "../../../shared/ui/Text";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { PromptField } from "../../../shared/ui/PromptField";
import { Button } from "../../../shared/ui/Button";
import { useT } from "../../../shared/i18n";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { captureDraft, dropPastedText, insertRestoredText } from "../../../shared/lib/draftRestore";
import {
  capturePastedTextAttachment,
  MIN_PASTED_TEXT_LENGTH,
  placePastedText,
  type PastedTextAttachment,
} from "../model/pastedTextAttachment";
import { droppedFileCount } from "../../../shared/lib/externalDrop";
import { useExternalDropFeedback } from "../../../shared/hooks/useExternalDropFeedback";
import { attachmentDropVerdict } from "../model/attachmentDrop";
import {
  clipboardTextWithAttachments,
  isFileReferenceText,
  copyMessage,
  messageFromClipboard,
  nativeClipboardAttachments,
} from "../../../platform/tauri/clipboard";
import {
  attachmentsFromFiles,
  filesFromClipboard,
  pickAttachments,
  revokeAttachment,
} from "../model/attachments";
import { collectSkippedAttachments } from "../model/attachmentSkips";
import { beginAttachmentRead, type AttachmentReadCapacity } from "../model/attachmentReadCapacity";
import {
  attachmentDraftTokens,
  insertAtSelection,
  isStandaloneDraftReference,
} from "../model/attachmentTokens";
import {
  attachPastedImages,
  pastedImageText,
  pasteNeedsRead,
  releasePastedImages,
  settlePastedImages,
  type AttachedPastedImages,
  type PastedImageText,
} from "../model/pastedImages";
import { dropLimitNotice, pastedTextFilesInDraft, pasteLimitNotice } from "../model/pasteLimit";
import { extractChatCitations, type ComposerCitation } from "../model/chatCitation";
import {
  CITATION_CLIPBOARD_TYPE,
  citationClipboard,
  citationsAfterEdit,
  insertPastedCitations,
  liveCitations,
  pastedCitations,
  removeCitation,
  serializeCitationDraft,
} from "../model/citationTokens";
import {
  collapseSkillGroupRuns,
  expandSkillGroupTokens,
  skillGroupUnavailableMessage,
  unavailableSkillGroups,
} from "../../skills/public/skillGroups";
import { ComposerAddMenu } from "./ComposerAddMenu";
import { ComposerCitations } from "./ComposerCitations";
import { ComposerHighlight, type ComposerReferenceContext } from "./ComposerHighlight";
import { ComposerInlineEditor } from "./ComposerInlineEditor";
import { useMailMentionAvailable, useMailMentionTitlesVersion } from "./useComposerMailMentions";
import { leadingModeCommand, MODE_COMMAND_INDENT } from "./modeCommands";
import {
  QueuedEditSuggestions,
  type QueuedEditSuggestionScope,
  type QueuedEditSuggestionsHandle,
} from "./QueuedEditSuggestions";
import {
  applyMentionDeletion,
  applyUndoableTextareaEdit,
  selectedComposerAttachments,
} from "./composerTextareaEdit";
import {
  addDraftAttachments,
  applyQueuedEdit,
  deleteDraftTokenAtCaret,
  editDraftText,
  hasQueuedEditChanges,
  isQueuedEditEmpty,
  queuedEditDraft,
  removeDraftAttachment,
  type QueuedEditDraft,
  type QueuedPasteLayout,
} from "../model/queuedMessageEdit";
import type { Attachment, QueuedMessage } from "../model/session";
import { AttachmentChip } from "./AttachmentChip";
import { installAttachmentSelectionPolicy } from "./attachmentSelectionPolicy";
import {
  retainParentInput,
  useParentInputClosure,
  useParentInputsClosed,
  mutateParentInput,
} from "../data/parentInputClosure";

type CutVersion = QueuedEditDraft & { start: number; end: number };

type EditFeedback = { title: string; detail?: string };

type Props = {
  parentSessionId?: string;
  message: QueuedMessage;
  /** False when the harness cannot take attachments: chips can then only be removed. */
  canAttach: boolean;
  references?: ComposerReferenceContext;
  /** Enables the composer's `/` and `@` menus for this chat. */
  suggestions?: QueuedEditSuggestionScope;
  onSave: (text: string, attachments: Attachment[]) => boolean | void;
  /** Take the message out of the queue; offered when nothing would be left to send. */
  onRemove: () => void;
  onCancel: () => void;
};

/** Root/message ownership changes retire the old refs and admitted file reads. */
export function QueuedMessageEditDialog(props: Props) {
  return (
    <QueueEditContent
      key={JSON.stringify([props.parentSessionId ?? null, props.message.id])}
      {...props}
    />
  );
}

/** Dispatch may have happened before a callback threw, so a throw keeps the input as unknown. */
function dispatchSave<Input extends object>(
  onSave: Props["onSave"],
  next: { text: string; attachments: Attachment[] },
  retained: { update: (input: Input & { disposition: string }) => unknown; release: () => void },
  input: Input,
  outcome: { accepted: () => void; refused: () => void; failed: (detail: string) => void },
) {
  try {
    if (onSave(next.text, next.attachments) === false) {
      retained.release();
      outcome.refused();
      return;
    }
    retained.update({ ...input, disposition: "accepted-unknown" });
    outcome.accepted();
  } catch (reason) {
    // The visible error is not an authoritative rejection; keep the original input as unknown.
    retained.update({ ...input, disposition: "dispatch-unknown" });
    const { message, details } = describeRemoteError(reason);
    outcome.failed([...new Set([message, details].filter(Boolean))].join("\n\n"));
  }
}

/** Reads and applies prepared attachments; `release` always runs, as the `finally` of the read. */
async function finishCollect(steps: {
  read: () => Promise<Attachment[]>;
  apply: (incoming: Attachment[]) => unknown;
  isAlive: () => boolean;
  setError: (message: string) => void;
  release: () => void;
}) {
  try {
    steps.apply(await steps.read());
  } catch (reason) {
    if (steps.isAlive()) steps.setError(errorText(reason));
  } finally {
    steps.release();
  }
}

/** Edits a queued message's text and attachments in a dialog instead of the queue row. */
function QueueEditContent({
  parentSessionId,
  message,
  canAttach,
  references,
  suggestions,
  onSave,
  onRemove,
  onCancel,
}: Props) {
  const t = useT();
  const parentClosed = useParentInputsClosed(parentSessionId);
  const mailEnabledHere = useMailMentionAvailable(
    suggestions ? (suggestions.runsHere ?? !suggestions.remote) : true,
  );
  useMailMentionTitlesVersion();
  // Quotes live beside the text, as in the composer; the row's text keeps them serialized.
  const [source] = useState(() => extractChatCitations(message.text));
  const body = { ...message, text: source.text };
  const citationCommentDrafts = useRef(new Map<string, string>());
  const [citations, setCitations] = useState<ComposerCitation[]>(source.citations);
  const [inlineAttachments, setInlineAttachments] = useState<ReadonlySet<string> | null>(null);
  const inlineActive = inlineAttachments !== null;
  const menus = useRef<QueuedEditSuggestionsHandle>(null);
  const [draft, setDraft] = useState<QueuedEditDraft>(() => queuedEditDraft(body));
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [error, setError] = useState<string | EditFeedback | null>(null);
  // A plain string is an already-written sentence; an object keeps its raw detail behind Details.
  const feedback = typeof error === "string" ? { title: error } : error;
  const [loadingAttachments, setLoadingAttachments] = useState(0);
  const pendingAttachments = useRef(0);
  const pendingSlots = useRef(new Set<string | symbol>());
  const field = useRef<HTMLTextAreaElement>(null);
  const dropBox = useRef<HTMLDivElement>(null);
  const dropFeedback = useExternalDropFeedback();
  const draftRef = useRef(draft);
  const applyingCut = useRef(false);
  const applyingCitationEdit = useRef(false);
  /** The field's value before the user edit now being applied; null for programmatic changes. */
  const userEditBefore = useRef<string | null>(null);
  const cuts = useRef<{ before: CutVersion; after: CutVersion; native: boolean }[]>([]);
  /** Where the caret goes once the next draft is rendered. */
  const pendingCaret = useRef<number | null>(null);
  /** Attachments added here: theirs to release if the edit does not keep them. */
  const added = useRef(new Map<string, Attachment>());
  const saved = useRef(false);
  const alive = useRef(true);
  const canAttachRef = useRef(canAttach);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- publishes the committed draft and attach flag to handlers and parent-input snapshots that read the refs outside render
  useLayoutEffect(() => {
    draftRef.current = draft;
    canAttachRef.current = canAttach;
  }, [draft, canAttach]);
  const parentChanged = useParentInputClosure(
    {
      kind: "queue-edit",
      sessionId: parentSessionId,
      snapshot: () => ({
        message,
        draft: draftRef.current,
        actualText: field.current?.value ?? draftRef.current.text,
        confirmingDiscard,
        error,
        pendingAttachments: pendingAttachments.current,
        addedAttachments: [...added.current.values()],
        saved: saved.current,
        alive: alive.current,
        canAttach: canAttachRef.current,
      }),
    },
    field,
  );

  const updateDraft = (next: QueuedEditDraft) => {
    if (!parentChanged.canMutate()) return;
    parentChanged();
    draftRef.current = next;
    setDraft(next);
  };

  const hasCitations = liveCitations(citations).length > 0;
  const empty = !hasCitations && isQueuedEditEmpty(body, draft);
  const dirty =
    hasQueuedEditChanges(body, draft) ||
    JSON.stringify(liveCitations(citations)) !== JSON.stringify(source.citations);
  const tokens = attachmentDraftTokens(draft.attachments);
  const saveReasonId = useId();
  const saveReason = parentClosed
    ? t("Preparing session checkpoint. Your draft is kept.")
    : loadingAttachments > 0
      ? t("Wait for the files to load.")
      : empty
        ? t("Write a message or keep an attachment.")
        : undefined;
  const skillNames = references?.names ?? new Set<string>();
  const leadingMode = leadingModeCommand(draft.text, skillNames, { shell: true });

  useEffect(() => {
    const el = field.current;
    if (!el) return;
    const removePolicy = installAttachmentSelectionPolicy(el, () => draftRef.current.attachments);
    const onBeforeInput = () => {
      userEditBefore.current = el.value;
    };
    el.addEventListener("beforeinput", onBeforeInput);
    return () => {
      removePolicy();
      el.removeEventListener("beforeinput", onBeforeInput);
    };
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = field.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    alive.current = true;
    const files = added.current;
    return () => {
      alive.current = false;
      const keep = saved.current
        ? new Set(draftRef.current.attachments.map((file) => file.id))
        : new Set<string>();
      for (const file of files.values()) {
        if (!keep.has(file.id)) revokeAttachment(file);
      }
    };
  }, []);

  // Grow with the text up to the CSS max height, then scroll.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    if (pendingCaret.current !== null) {
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [draft.text, inlineActive]);

  const requestClose = () => {
    parentChanged();
    if (confirmingDiscard) setConfirmingDiscard(false);
    else if (dirty || loadingAttachments > 0) setConfirmingDiscard(true);
    else onCancel();
  };

  const save = () =>
    mutateParentInput(parentChanged, () => {
      if (empty || pendingAttachments.current > 0) return;
      const edited = applyQueuedEdit(body, draft);
      // The queue sends later without this dialog, so a group token must leave as its members.
      const groups = references?.skillGroups ?? [];
      const unavailable = unavailableSkillGroups(edited.text, groups);
      if (unavailable.length) {
        setError(skillGroupUnavailableMessage(unavailable));
        return;
      }
      const next = {
        ...edited,
        text: serializeCitationDraft(expandSkillGroupTokens(edited.text, groups), citations),
      };
      const input = {
        source: "queue-edit-save-intent",
        message,
        draft: draftRef.current,
        next,
      };
      const retained = retainParentInput({
        kind: "queue-edit",
        sessionId: parentSessionId,
        snapshot: () => input,
      });
      dispatchSave(onSave, next, retained, input, {
        accepted: () => {
          saved.current = true;
          parentChanged();
          setError(null);
        },
        refused: () => setError(t("Could not save changes.")),
        failed: (detail) => setError({ title: t("Could not save changes."), detail }),
      });
    });

  const change = (text: string, caret: number) => {
    if (!parentChanged.canMutate()) return;
    const edit = editDraftText(draftRef.current, text, caret);
    pendingCaret.current = edit.caret;
    setError(null);
    updateDraft(edit.draft);
  };

  const attach = (received: Attachment[], pasteLayout?: QueuedPasteLayout) => {
    const open = alive.current && !saved.current;
    const incoming = open && canAttachRef.current ? received : [];
    if (!incoming.length) received.forEach(revokeAttachment);
    // A paste can have text to put back even when none of its files was attached.
    if (!open || (!incoming.length && !pasteLayout?.caret)) return;
    const el = field.current;
    const caret = pendingCaret.current;
    const selection = caret === null ? captureDraft(el) : { start: caret, end: caret };
    const result = addDraftAttachments(draftRef.current, incoming, selection, pasteLayout);
    if (!incoming.length && result.draft.text === draftRef.current.text) return;
    for (const file of incoming) {
      if (result.draft.attachments.includes(file)) {
        added.current.set(file.id, file);
      } else revokeAttachment(file);
    }
    pendingCaret.current = result.caret;
    if (el) {
      const start = selection?.start ?? draftRef.current.text.length;
      const end = selection?.end ?? start;
      const after = { start: result.caret, end: result.caret };
      const before = { ...draftRef.current, start, end };
      cuts.current = [
        { before, after: { ...result.draft, ...after }, native: false },
        ...cuts.current,
      ].slice(0, 12);
    }
    updateDraft(result.draft);
    el?.focus();
  };

  const remove = (id: string) => {
    if (!parentChanged.canMutate()) return;
    const file = draftRef.current.attachments.find((item) => item.id === id);
    if (file && added.current.delete(id)) revokeAttachment(file);
    updateDraft(removeDraftAttachment(draftRef.current, id));
    field.current?.focus();
  };

  const insertToken = (token: string) => {
    const el = field.current;
    if (!el) return;
    const edit = insertAtSelection(el.value, captureDraft(el), token, true);
    change(edit.text, edit.caret);
    el.focus();
  };

  const changeCitations = (next: ComposerCitation[], removed?: number) => {
    if (!parentChanged.canMutate()) return;
    const current = draftRef.current.text;
    const result =
      removed === undefined
        ? { text: current, citations: next }
        : removeCitation(current, citations, removed);
    const { text } = result;
    setCitations(result.citations);
    if (text !== current) change(text, Math.min(field.current?.selectionStart ?? 0, text.length));
    else parentChanged();
  };

  // File comment tokens travel with their snapshots, so a cut comment pastes back whole.
  const copyCitationSelection = (event: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const el = event.currentTarget;
    const { value, selectionStart, selectionEnd } = el;
    if (selectionStart === selectionEnd) return;
    const clipboard = citationClipboard(value.slice(selectionStart, selectionEnd), citations);
    if (!clipboard) return;
    event.preventDefault();
    // Other apps get readable labels; a bare `[quoteN]` would bind to another comment.
    event.clipboardData.setData("text/plain", clipboard.plain);
    event.clipboardData.setData(CITATION_CLIPBOARD_TYPE, clipboard.payload);
    if (!cut || !parentChanged.canMutate()) return;
    // The input handler sees the cut as a user edit and drops comments left without a token.
    userEditBefore.current = value;
    applyUndoableTextareaEdit(
      el,
      value.slice(0, selectionStart) + value.slice(selectionEnd),
      selectionStart,
      applyingCitationEdit,
    );
  };

  const restoreCut = (field: HTMLTextAreaElement, version: CutVersion) => {
    updateDraft(version);
    field.value = version.text;
    field.setSelectionRange(version.start, version.end);
  };

  const findCut = (undo: boolean, next?: string) =>
    cuts.current.find(({ before, after, native }) => {
      const from = undo ? after : before;
      const to = undo ? before : after;
      return (
        from.text === draftRef.current.text &&
        from.attachments === draftRef.current.attachments &&
        (next === undefined ? !native : next === to.text)
      );
    });

  /** One undo step for the text and its attachments. */
  const applyUndoableDraft = (
    el: HTMLTextAreaElement,
    before: CutVersion,
    edited: { draft: QueuedEditDraft; caret: number },
  ) => {
    const after = { ...edited.draft, start: edited.caret, end: edited.caret };
    const entry = { before, after, native: false };
    cuts.current = [entry, ...cuts.current].slice(0, 12);
    updateDraft(after);
    entry.native = applyUndoableTextareaEdit(el, after.text, after.start, applyingCut);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposition(event.nativeEvent)) return;
    if (!parentChanged.canMutate()) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && /^[zy]$/i.test(event.key)) {
      const undo = event.key.toLowerCase() === "z" && !event.shiftKey;
      const cut = findCut(undo);
      if (cut) {
        event.preventDefault();
        restoreCut(event.currentTarget, undo ? cut.before : cut.after);
        return;
      }
    }
    if (event.key === "Escape" && menus.current?.dismiss()) {
      event.preventDefault();
      return;
    }
    if (menus.current?.keyDown(event)) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
      return;
    }
    const back = event.key === "Backspace";
    if (!back && event.key !== "Delete") return;
    const el = event.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return;
    const edit = deleteDraftTokenAtCaret(
      draftRef.current,
      el.selectionStart,
      back ? "back" : "forward",
    );
    if (!edit) return;
    event.preventDefault();
    if (
      edit.mentionEnd !== undefined &&
      applyMentionDeletion(el, { text: edit.draft.text, caret: edit.caret, end: edit.mentionEnd })
    )
      return;
    pendingCaret.current = edit.caret;
    updateDraft(edit.draft);
  };

  const copySelection = (event: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const el = event.currentTarget;
    const { value, selectionStart, selectionEnd } = el;
    const before = draftRef.current;
    const selection = selectedComposerAttachments(
      value,
      selectionStart,
      selectionEnd,
      before.attachments,
    );
    if (!selection) {
      copyCitationSelection(event, cut);
      return;
    }
    event.preventDefault();
    const isCurrent = () => alive.current && field.current === el && parentChanged.canMutate();
    if (!isCurrent()) return;
    const { text, selected, start, end } = selection;
    void copyMessage(text, selected)
      .then(() => {
        if (
          !cut ||
          !isCurrent() ||
          draftRef.current !== before ||
          el.value !== value ||
          el.selectionStart !== selectionStart ||
          el.selectionEnd !== selectionEnd
        )
          return;
        const edited = editDraftText(before, value.slice(0, start) + value.slice(end), start);
        // Added files remain owned by the editor until Save or discard, including cut files.
        applyUndoableDraft(el, { ...before, start, end }, edited);
      })
      .catch((cause: unknown) => {
        if (isCurrent())
          setError({ title: t("Could not copy the selection."), detail: errorText(cause) });
      });
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!parentChanged.canMutate()) {
      event.preventDefault();
      return;
    }
    const data = event.clipboardData;
    const payload = data.getData(CITATION_CLIPBOARD_TYPE);
    const target = captureDraft(event.currentTarget);
    const pastedComments = payload ? pastedCitations(payload, citations.length) : null;
    const message = pastedComments ? null : messageFromClipboard(data);
    const textFiles = target
      ? pastedTextFilesInDraft(data, target, canAttach, draftRef.current.attachments)
      : "unsupported";
    const tooLong =
      target && pasteLimitNotice(data, target, textFiles, (pastedComments ?? message)?.text);
    if (tooLong) {
      event.preventDefault();
      setError(tooLong);
      return;
    }
    if (pastedComments) {
      event.preventDefault();
      const { value, selectionStart, selectionEnd } = event.currentTarget;
      const edit = insertPastedCitations(
        value,
        { start: selectionStart, end: selectionEnd },
        pastedComments.text,
      );
      // Pasting over a chip deletes its comment like any other user edit.
      setCitations(
        citationsAfterEdit(value, edit.text, [...citations, ...pastedComments.citations]),
      );
      applyUndoableTextareaEdit(event.currentTarget, edit.text, edit.caret, applyingCitationEdit);
      // The inline editor reports its input later. Without the text in this same render, React
      // would put the old draft back into the controlled field first.
      change(edit.text, edit.caret);
      return;
    }
    const landing = message ? null : captureDraft(event.currentTarget);
    const withImages = landing && pastedImageText(data, landing, textFiles === "allowed");
    if (withImages) {
      event.preventDefault();
      pasteImages(event.currentTarget, landing, withImages);
      return;
    }
    const files = message?.files ?? filesFromClipboard(data);
    if (files.length > 0) {
      event.preventDefault();
      const { value, selectionStart, selectionEnd } = event.currentTarget;
      if (message?.text) {
        change(
          value.slice(0, selectionStart) + message.text + value.slice(selectionEnd),
          selectionStart + message.text.length,
        );
      }
      if (!canAttach) return;
      const pastedDraft = draftRef.current;
      const end = message?.text ? (pendingCaret.current ?? selectionStart) : selectionEnd;
      const start = message?.text ? end - message.text.length : selectionStart;
      void attachBlobs(files, (incoming) =>
        message?.referenceText && draftRef.current === pastedDraft && start >= 0
          ? {
              range: { start, end },
              textWithAttachments: (attachments) =>
                clipboardTextWithAttachments(message, incoming, attachments),
            }
          : undefined,
      );
      return;
    }
    // A webview reports a pasted screenshot or copied file as text only (or
    // nothing); both live on the native clipboard.
    const text = data.getData("text/plain");
    if (target && isStandaloneDraftReference(text, draftRef.current.attachments)) {
      event.preventDefault();
      const { start, end, value } = target;
      const edit = insertAtSelection(value, { start, end }, text, true);
      applyUndoableDraft(
        event.currentTarget,
        { ...draftRef.current, start, end },
        editDraftText(draftRef.current, edit.text, edit.caret),
      );
      return;
    }
    // A copied sent message carries each group as its members; the draft keeps one chip.
    const folded = collapseSkillGroupRuns(text, references?.skillGroups ?? []);
    if (target && !message && folded !== text && folded.length < MIN_PASTED_TEXT_LENGTH) {
      event.preventDefault();
      const { start, end, value } = target;
      applyUndoableDraft(
        event.currentTarget,
        { ...draftRef.current, start, end },
        editDraftText(
          draftRef.current,
          value.slice(0, start) + folded + value.slice(end),
          start + folded.length,
        ),
      );
      return;
    }
    const paste =
      canAttach && !message && !isFileReferenceText(text)
        ? capturePastedTextAttachment(event.currentTarget, text)
        : undefined;
    if (paste) {
      event.preventDefault();
      pasteText(paste);
      return;
    }
    if (!canAttach || (text && !isFileReferenceText(text))) return;
    event.preventDefault();
    const captured = isFileReferenceText(text) ? captureDraft(event.currentTarget) : null;
    let clipboardConsumed = false;
    void collect(
      async (capacity) => {
        const { files: pasted, warning } = await nativeClipboardAttachments(text, capacity);
        clipboardConsumed =
          pasted.length > 0 || !!warning || !!capacity.notice() || capacity.matchedPendingPath;
        if (alive.current && warning) setError(warning);
        return pasted;
      },
      () => {
        if (!captured) return;
        if (clipboardConsumed) dropPastedText(captured, text);
        else insertRestoredText(captured, text);
      },
    );
  };

  /** The text lands at once; each attached image then takes its marker's place. */
  const pasteImages = (
    el: HTMLTextAreaElement,
    { value, start, end }: { value: string; start: number; end: number },
    paste: PastedImageText,
  ) => {
    const { text } = paste;
    const before = draftRef.current;
    const edited = editDraftText(
      before,
      value.slice(0, start) + text + value.slice(end),
      start + text.length,
    );
    setCitations(citationsAfterEdit(value, edited.draft.text, citations));
    applyUndoableDraft(el, { ...before, start, end }, edited);
    pendingCaret.current = edited.caret;
    const settle = () => {
      const current = draftRef.current;
      const caret = pendingCaret.current ?? field.current?.selectionStart ?? current.text.length;
      const result = settlePastedImages(paste, current.text, caret);
      if (result.text !== current.text && alive.current && !saved.current) {
        pendingCaret.current = result.caret;
        updateDraft({ ...current, text: result.text });
      }
      return result.notice;
    };
    if (!pasteNeedsRead(paste) || (!canAttach && !paste.longText)) {
      setError(settle());
      releasePastedImages(paste);
      return;
    }
    let pasted: AttachedPastedImages | undefined;
    void collect(
      async (capacity) => {
        pasted = await attachPastedImages(
          paste,
          () => draftRef.current.text,
          canAttach ? capacity : null,
        );
        return pasted.files;
      },
      undefined,
      () => {
        const current = draftRef.current.text;
        let caret = pendingCaret.current ?? field.current?.selectionStart ?? current.length;
        return {
          range: { start: 0, end: current.length },
          textWithAttachments: (attachments) => {
            const placed = pasted?.place(current, caret, attachments);
            caret = placed?.caret ?? caret;
            return placed?.text;
          },
          caret: () => caret,
        };
      },
    )
      .then(() => addNotice(settle()))
      .finally(() => releasePastedImages(paste));
  };

  /** Long text without images. It becomes a file, and stays in the message when that fails. */
  const pasteText = (paste: PastedTextAttachment) => {
    let reason: string | null = null;
    let kept = false;
    void collect(
      async (capacity) => {
        const skips = collectSkippedAttachments();
        const attached = await attachmentsFromFiles([paste.file], {
          onSkipped: skips.onSkipped,
          capacity,
        }).catch((error: unknown): Attachment[] => {
          reason = errorText(error);
          return [];
        });
        if (!reason) reason = skips.notice();
        return attached;
      },
      undefined,
      (incoming) => {
        const value = draftRef.current.text;
        const range = paste.range(value);
        let caret = range.start;
        return {
          range,
          textWithAttachments: (attachments) => {
            kept = !attachments.some((file) => file.id === incoming[0]?.id);
            const edit = placePastedText(paste, value, incoming[0], attachments);
            caret = edit.caret;
            return edit.text.slice(range.start, edit.caret);
          },
          caret: () => caret,
        };
      },
    ).then(() => {
      if (kept)
        addNotice(t("The pasted text could not be saved as a file, so it stays in the message."));
      addNotice(reason);
    });
  };

  /** Adds to what the read already said. */
  const addNotice = (notice: string | null) => {
    if (!notice || !alive.current) return;
    setError((current) => {
      const title = typeof current === "string" ? current : current?.title;
      if (!title) return notice;
      if (title.includes(notice)) return current;
      const joined = `${title} ${notice}`;
      return typeof current === "object" ? { ...current, title: joined } : joined;
    });
  };

  const collect = async (
    read: (capacity: AttachmentReadCapacity) => Promise<Attachment[]>,
    restore?: (incoming: Attachment[]) => void,
    pasteLayout?: (incoming: Attachment[]) => QueuedPasteLayout | undefined,
  ) => {
    const admitted = parentChanged.admit();
    if (!admitted) return;
    return admitted.run(async () => {
      const pending = retainParentInput({
        kind: "queue-edit",
        sessionId: parentSessionId,
        snapshot: () => ({
          source: "queue-edit-attachment-preparation",
          messageId: message.id,
          draft: draftRef.current,
          status: "pending",
        }),
      });
      pendingAttachments.current += 1;
      parentChanged();
      setLoadingAttachments(pendingAttachments.current);
      setError(null);
      const capacity = beginAttachmentRead(() => {
        const current = draftRef.current;
        const range = pendingCaret.current === null && captureDraft(field.current);
        if (!range || range.start === range.end) return current.attachments;
        return editDraftText(
          current,
          current.text.slice(0, range.start) + current.text.slice(range.end),
          range.start,
        ).draft.attachments;
      }, pendingSlots.current);
      await finishCollect({
        read: () => read(capacity),
        apply: (incoming) =>
          admitted.apply(() => {
            restore?.(incoming);
            attach(incoming, pasteLayout?.(incoming));
            const limit = capacity.notice();
            if (limit && alive.current)
              setError((previous) =>
                [typeof previous === "string" ? previous : null, limit].filter(Boolean).join(" "),
              );
          }),
        isAlive: () => alive.current,
        setError: (detail) => setError({ title: t("Could not read attachments."), detail }),
        release: () => {
          capacity.finish();
          pendingAttachments.current -= 1;
          parentChanged();
          pending.release();
          if (alive.current) setLoadingAttachments(pendingAttachments.current);
        },
      });
    });
  };

  /** Pasted and dropped files: valid ones attach, skipped blobs are named instead of vanishing. */
  const attachBlobs = (
    files: File[],
    pasteLayout?: (incoming: Attachment[]) => QueuedPasteLayout | undefined,
  ) =>
    collect(
      async (capacity) => {
        const skips = collectSkippedAttachments();
        const attached = await attachmentsFromFiles(files, {
          onSkipped: skips.onSkipped,
          capacity,
        });
        const notice = skips.notice();
        if (alive.current && notice) setError(notice);
        return attached;
      },
      undefined,
      pasteLayout,
    );

  const hasFiles = (event: DragEvent) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");

  return (
    <>
      <Modal
        title={t("Edit queued message")}
        size="md"
        fitViewport
        onClose={requestClose}
        onEscape={() => {
          if (!menus.current?.dismiss()) requestClose();
        }}
        footer={
          <ModalActions
            reason={saveReason}
            reasonId={saveReasonId}
            start={
              empty ? (
                <Button
                  variant="ghost"
                  tone="danger"
                  type="button"
                  disabled={parentClosed}
                  onClick={() => mutateParentInput(parentChanged, onRemove)}
                >
                  {t("Remove from queue")}
                </Button>
              ) : undefined
            }
          >
            <Button variant="ghost" type="button" onClick={requestClose}>
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              type="button"
              disabled={!!saveReason}
              aria-describedby={saveReason ? saveReasonId : undefined}
              onClick={save}
              shortcut="Mod+Enter"
            >
              {t("Save")}
            </Button>
          </ModalActions>
        }
      >
        <div
          className="flex flex-col gap-3"
          onDragOver={(event) => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            const block = !canAttach
              ? "unsupported"
              : !parentChanged.canMutate()
                ? "unavailable"
                : null;
            event.dataTransfer.dropEffect = block ? "none" : "copy";
            dropFeedback.show(
              dropBox.current,
              attachmentDropVerdict(
                droppedFileCount(event.dataTransfer),
                draftRef.current.attachments.length,
                block,
              ),
              event,
            );
          }}
          onDragLeave={(event) => {
            const next = event.relatedTarget as Node | null;
            if (next && event.currentTarget.contains(next)) return;
            dropFeedback.hide();
          }}
          onDrop={(event) => {
            dropFeedback.hide();
            if (!parentChanged.canMutate()) {
              event.preventDefault();
              return;
            }
            const tooLong = dropLimitNotice(event, field.current, canAttach);
            if (tooLong) {
              event.preventDefault();
              setError(tooLong);
              return;
            }
            if (!hasFiles(event)) return;
            event.preventDefault();
            if (!canAttach) return;
            const files = [...event.dataTransfer.files];
            void attachBlobs(files);
          }}
        >
          {/* One field frame like the composer: attachments on top, the attach action below. */}
          <PromptField
            ref={field}
            label={t("Queued message text")}
            readOnly={parentClosed}
            hidden={inlineActive}
            aria-hidden={inlineActive || undefined}
            value={draft.text}
            indent={leadingMode ? MODE_COMMAND_INDENT : undefined}
            overlay={
              inlineActive ? undefined : (
                <ComposerHighlight
                  text={draft.text}
                  mode={leadingMode}
                  names={skillNames}
                  skillParts={references?.skillParts ?? ((text) => [{ text }])}
                  mentions={references?.mentions ?? new Map()}
                  mcpTags={references?.mcpTags ?? []}
                  {...references}
                  mailLabel={references?.mailLabel ?? t("Mail")}
                  allowMailTitles={(references?.allowMailTitles ?? true) && mailEnabledHere}
                  attachments={draft.attachments}
                  citations={citations.length}
                  citationSources={citations}
                  field={field}
                />
              )
            }
            minRows={5}
            maxRows={14}
            spellCheck={false}
            placeholder={t("Message")}
            // The inline editor writes the field's value directly, so React's change tracking misses it.
            onChange={() => {}}
            onInput={(event) => {
              const el = event.currentTarget;
              if (!parentChanged.canMutate()) return;
              const before = userEditBefore.current;
              userEditBefore.current = null;
              const { inputType } = event.nativeEvent as InputEvent;
              const undo = inputType === "historyUndo";
              const cut = (undo || inputType === "historyRedo") && findCut(undo, el.value);
              if (cut) restoreCut(el, undo ? cut.before : cut.after);
              else if (!applyingCut.current && el.value !== draftRef.current.text) {
                // A file comment goes with its last token and returns when undo restores it.
                const after = el.value;
                if (before !== null)
                  setCitations((current) => citationsAfterEdit(before, after, current));
                change(after, el.selectionStart ?? after.length);
              }
              menus.current?.sync(el);
            }}
            onClick={(event) => menus.current?.sync(event.currentTarget)}
            onKeyUp={(event) => menus.current?.sync(event.currentTarget, true)}
            onSelect={(event) => menus.current?.sync(event.currentTarget, true)}
            onKeyDown={onKeyDown}
            onCopy={(event) => copySelection(event, false)}
            onCut={(event) => copySelection(event, true)}
            onPaste={onPaste}
            frameProps={{ ref: dropBox }}
            frameClassName="[--composer-draft-max-height:20rem]"
            header={
              hasCitations || draft.attachments.length > 0 ? (
                <>
                  <ComposerCitations
                    citations={citations}
                    disabled={parentClosed}
                    disabledReason={
                      parentClosed ? t("This queued message is no longer available.") : undefined
                    }
                    onChange={changeCitations}
                    drafts={citationCommentDrafts}
                  />
                  {draft.attachments.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
                      {draft.attachments.map((file, index) => (
                        <AttachmentChip
                          key={file.id}
                          attachment={file}
                          token={tokens[index]}
                          draft={
                            suggestions ? { projectRoot: suggestions.executionCwd } : undefined
                          }
                          onInsertToken={
                            inlineAttachments?.has(file.id)
                              ? undefined
                              : () => insertToken(tokens[index])
                          }
                          onRemove={() => remove(file.id)}
                          onReturnToText={() => field.current?.focus()}
                        />
                      ))}
                    </div>
                  ) : null}
                </>
              ) : null
            }
            toolbarLeading={
              canAttach ? (
                <ComposerAddMenu
                  disabled={parentClosed}
                  disabledReason={t("This queued message is no longer available.")}
                  onUpload={() => void collect((capacity) => pickAttachments(undefined, capacity))}
                />
              ) : undefined
            }
          >
            <ComposerInlineEditor
              field={field}
              text={draft.text}
              attachmentProjectRoot={suggestions?.executionCwd}
              references={{
                names: skillNames,
                skillParts: references?.skillParts ?? ((text) => [{ text }]),
                skillGroups: references?.skillGroups,
                skillDetails: references?.skillDetails,
                mentions: references?.mentions ?? new Map(),
                mcpTags: references?.mcpTags ?? [],
                attachments: draft.attachments,
                citations: citations.length,
                citationSources: citations,
                modeEnd: leadingMode?.end ?? 0,
                onOpenFile: references?.onOpenFile,
                mailLabel: references?.mailLabel ?? t("Mail"),
                allowMailTitles: (references?.allowMailTitles ?? true) && mailEnabledHere,
              }}
              label={t("Queued message text")}
              placeholder={t("Message")}
              readOnly={parentClosed}
              disabled={false}
              disabledReason={
                parentClosed ? t("This queued message is no longer available.") : undefined
              }
              spellCheck={false}
              onInlineAttachments={setInlineAttachments}
              onRemoveAttachment={remove}
              citationCommentDrafts={citationCommentDrafts}
              onChangeCitations={changeCitations}
            />
          </PromptField>
          {suggestions ? (
            <QueuedEditSuggestions
              ref={menus}
              scope={suggestions}
              field={field}
              anchor={dropBox}
              canEdit={parentChanged.canMutate}
              onEdit={change}
              onError={setError}
            />
          ) : null}

          {loadingAttachments > 0 ? <LoadingText delay={false}>{t("Loading…")}</LoadingText> : null}

          {draft.attachments.some((file) => file.missing) ? (
            <Text as="p" size="caption" tone="warning">
              {t("Missing files are dropped from the message when you save.")}
            </Text>
          ) : null}
          {feedback ? (
            <ErrorNotice variant="banner" title={feedback.title} detail={feedback.detail} />
          ) : null}
        </div>
      </Modal>
      {confirmingDiscard ? (
        <ConfirmDialog
          request={{
            title: t("Discard your changes?"),
            message: t("Your edits to this queued message are lost."),
            confirmLabel: t("Discard"),
            cancelLabel: t("Keep editing"),
            onConfirm: () => {
              parentChanged();
              onCancel();
            },
            onCancel: () => {
              parentChanged();
              setConfirmingDiscard(false);
            },
          }}
          onSettle={() => {}}
        />
      ) : null}
    </>
  );
}
