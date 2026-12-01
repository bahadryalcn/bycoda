import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { observeResize } from "../../../shared/lib/observeResize";
import { copyTextareaTextStyle } from "../model/textareaTextStyle";
import { dictationPreviewRange, subscribeDictationPreview } from "./composerTextareaEdit";

type Preview = { before: string; text: string; after: string };

/**
 * Fades the partial dictation text in the message box until it is final. The layer repeats
 * the draft invisibly, so its veil covers exactly the partial words. Place it directly after
 * the textarea; it copies the field's text style. The rich editor fades its own text.
 */
export function ComposerDictationPreview({
  field,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Preview>();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follow the partial text as dictation or typing changes the native field.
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
    const unsubscribe = subscribeDictationPreview(update);
    el.addEventListener("input", update);
    update();
    return () => {
      unsubscribe();
      el.removeEventListener("input", update);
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

  if (!preview) return null;
  return (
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
  );
}
