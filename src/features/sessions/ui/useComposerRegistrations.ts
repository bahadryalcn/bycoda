import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { registerDeviceImageComposer } from "../../devices/deviceImageComposer";
import { registerBrowserComposer } from "../../host-tools/browserComposer";
import { registerLogsComposer } from "../../host-tools/logsComposer";
import { useT } from "../../../shared/i18n";
import { MAX_ATTACHMENTS, mergeAttachments } from "../model/attachments";
import { tokensForIncoming } from "../model/attachmentTokens";
import {
  chatCitationToken,
  type ComposerCitation,
  type ToolContextCitation,
} from "../model/chatCitation";
import type { Attachment } from "../model/session";
import { applyTextareaEdit } from "./composerTextareaEdit";

type Options = {
  cwd: string | undefined;
  sessionId: string | undefined;
  disabled: boolean;
  attachmentsSupported: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** The Composer's attachment list; this hook only reads and replaces it in handlers. */
  attachmentsRef: RefObject<Attachment[]>;
  citationsRef: RefObject<ComposerCitation[]>;
  draftRevisionRef: RefObject<number>;
  canMutateDraft: () => boolean;
  addAttachments: (incoming: Attachment[]) => void;
  setAttachments: Dispatch<SetStateAction<Attachment[]>>;
  replaceCitations: (next: ComposerCitation[]) => void;
  setPasteError: (value: string | null) => void;
  syncHasText: (text: string) => void;
};

/**
 * Registers this Composer as the receiver of the Browser, Device and Logs tools
 * for its (cwd, session). Each receiver edits the draft only through the same
 * mutation gate and revision bump as a user edit, and refuses without touching
 * the draft when it cannot accept the whole item.
 */
export function useComposerRegistrations({
  cwd,
  sessionId,
  disabled,
  attachmentsSupported,
  inputRef,
  attachmentsRef,
  citationsRef,
  draftRevisionRef,
  canMutateDraft,
  addAttachments,
  setAttachments,
  replaceCitations,
  setPasteError,
  syncHasText,
}: Options) {
  const t = useT();
  useEffect(() => {
    if (!sessionId || !cwd || disabled) return;
    return registerBrowserComposer(cwd, sessionId, (file) => {
      if (!canMutateDraft()) return false;
      if (!attachmentsSupported || attachmentsRef.current.length >= MAX_ATTACHMENTS) return false;
      addAttachments([file]);
      return attachmentsRef.current.some((entry) => entry.id === file.id);
    });
  }, [
    cwd,
    sessionId,
    disabled,
    attachmentsSupported,
    addAttachments,
    attachmentsRef,
    canMutateDraft,
  ]);

  useEffect(() => {
    if (!sessionId || !cwd || disabled) return;
    return registerDeviceImageComposer(cwd, sessionId, (file, context, meta) => {
      if (!canMutateDraft()) return false;
      const el = inputRef.current;
      const previous = attachmentsRef.current;
      if (!el || !attachmentsSupported || previous.length >= MAX_ATTACHMENTS) return false;
      const next = mergeAttachments(previous, [file]);
      if (!next.some((entry) => entry.id === file.id)) return false;
      const imageToken = tokensForIncoming(previous, next.slice(previous.length)).trim();
      const citation: ToolContextCitation = {
        version: 1,
        id: crypto.randomUUID(),
        text: meta?.contextLine ?? context,
        comment: meta?.comment ?? "",
        tool: {
          kind: "device",
          label: meta?.label || file.name,
          ...(meta?.detail ? { detail: meta.detail } : {}),
        },
      };
      const quoteToken = chatCitationToken(citationsRef.current.length);
      const separator = el.value && !/\s$/.test(el.value) ? " " : "";
      const prompt =
        meta?.intent === "review"
          ? t("Review this screenshot for layout, clipping and contrast issues. Suggest fixes.")
          : "";
      const text = `${el.value}${separator}${imageToken} ${quoteToken} ${prompt}`;
      // Accept the image and device metadata chip in one synchronous draft edit.
      // Register the citation before dispatching the input event so `citationsAfterEdit` keeps it live.
      replaceCitations([...citationsRef.current, citation]);
      attachmentsRef.current = next;
      setAttachments(next);
      draftRevisionRef.current += 1;
      applyTextareaEdit(el, text, text.length);
      setPasteError(null);
      syncHasText(el.value);
      el.focus();
      return true;
    });
  }, [
    cwd,
    sessionId,
    disabled,
    attachmentsSupported,
    attachmentsRef,
    citationsRef,
    canMutateDraft,
    draftRevisionRef,
    inputRef,
    replaceCitations,
    setAttachments,
    setPasteError,
    syncHasText,
    t,
  ]);

  useEffect(() => {
    if (!sessionId || !cwd || disabled) return;
    return registerLogsComposer(cwd, sessionId, (text, meta) => {
      const el = inputRef.current;
      if (!canMutateDraft()) return false;
      if (!el || !text) return false;
      const citation: ToolContextCitation = {
        version: 1,
        id: crypto.randomUUID(),
        text,
        comment: meta?.comment ?? "",
        tool: {
          kind: meta?.kind ?? "logs",
          label: meta?.label || t("Logs"),
          ...(meta?.detail ? { detail: meta.detail } : {}),
        },
      };
      const quoteToken = chatCitationToken(citationsRef.current.length);
      const separator = el.value && !/\s$/.test(el.value) ? " " : "";
      const next = `${el.value}${separator}${quoteToken} `;
      replaceCitations([...citationsRef.current, citation]);
      draftRevisionRef.current += 1;
      applyTextareaEdit(el, next, next.length);
      syncHasText(el.value);
      el.focus();
      return true;
    });
  }, [
    cwd,
    sessionId,
    disabled,
    canMutateDraft,
    citationsRef,
    draftRevisionRef,
    inputRef,
    replaceCitations,
    syncHasText,
    t,
  ]);
}
