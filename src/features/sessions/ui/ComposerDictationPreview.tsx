import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useT } from "../../../shared/i18n";
import { observeResize } from "../../../shared/lib/observeResize";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { copyTextareaTextStyle } from "../model/textareaTextStyle";
import {
  dictationPreviewRange,
  holdDictationDuringComposition,
  insertKeptDictation,
  subscribeDictationPreview,
} from "./composerTextareaEdit";
import {
  dictationBox,
  dropKeptDictation,
  nameDictationBox,
  setDictationNotice,
  subscribeDictationBoxes,
} from "./dictatedText";

type Preview = { before: string; text: string; after: string };

/**
 * Dictation in the message box. It fades the partial text until it is final, and offers
 * final text that could not be placed safely. The layer repeats the draft invisibly, so its
 * veil covers exactly the partial words. Place this directly after the textarea; it copies
 * the field's text style. The rich editor fades its own text.
 */
export function ComposerDictationPreview({
  field,
  chat,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  /** The chat this box belongs to. Kept text is there again when the box reopens. */
  chat?: string;
}) {
  const t = useT();
  const layer = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Preview>();
  const [box, setBox] = useState<ReturnType<typeof dictationBox>>();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Show the kept text and notice of this chat's message box.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    if (chat) nameDictationBox(el, chat);
    const update = () => setBox(dictationBox(el));
    update();
    return subscribeDictationBoxes(update);
  }, [chat, field]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follow the partial text as dictation, typing or an IME changes the native field.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    const update = () => {
      const range = dictationPreviewRange(el);
      setPreview(
        range && {
          before: el.value.slice(0, range.start),
          text: el.value.slice(range.start, range.end),
          // A final line break needs another one to take up its line, as in the field.
          after: el.value.slice(range.end) + (el.value.endsWith("\n") ? "\n" : ""),
        },
      );
    };
    const release = holdDictationDuringComposition(el);
    const unsubscribe = subscribeDictationPreview(update);
    el.addEventListener("input", update);
    update();
    return () => {
      unsubscribe();
      el.removeEventListener("input", update);
      release();
    };
  }, [field]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the veil on the words while the native field scrolls or changes size.
  useLayoutEffect(() => {
    const el = field.current;
    const node = layer.current;
    if (!preview || !el || !node) return;
    copyTextareaTextStyle(getComputedStyle(el), node);
    const scroll = () => {
      node.scrollTop = el.scrollTop;
    };
    scroll();
    el.addEventListener("scroll", scroll);
    const unobserve = observeResize(el, scroll);
    return () => {
      el.removeEventListener("scroll", scroll);
      unobserve();
    };
  }, [field, preview]);

  const withField = (action: (el: HTMLTextAreaElement) => void) => () => {
    if (field.current) action(field.current);
  };
  return (
    <>
      {preview ? (
        <div
          ref={layer}
          aria-hidden
          data-composer-dictation-preview=""
          className="composer-highlight composer-dictation-preview pointer-events-none absolute inset-0 max-h-(--composer-draft-max-height) overflow-hidden"
        >
          {preview.before}
          <span>{preview.text}</span>
          {preview.after}
        </div>
      ) : null}
      {box?.notice ? (
        <InlineMessage
          tone="warning"
          inset="row"
          action={{
            label: t("Dismiss"),
            onClick: withField((el) => setDictationNotice(el, "")),
          }}
        >
          {box.notice}
        </InlineMessage>
      ) : null}
      {box?.kept.map(({ id, text }) => (
        <InlineMessage
          key={id}
          tone="warning"
          inset="row"
          data-kept-dictation=""
          action={{
            label: t("Insert"),
            ariaLabel: t("Insert dictated text: {p0}", { p0: text }),
            onClick: withField((el) => {
              if (insertKeptDictation(el, id)) el.focus();
            }),
          }}
          secondaryAction={{
            label: t("Dismiss"),
            ariaLabel: t("Dismiss dictated text: {p0}", { p0: text }),
            onClick: withField((el) => dropKeptDictation(el, id)),
          }}
        >
          {t("Not added to the draft: {p0}", { p0: text })}
        </InlineMessage>
      ))}
    </>
  );
}
