import { useEffect, useLayoutEffect, useRef, type ComponentProps } from "react";
import { ComposerQuestionForm } from "./ComposerQuestionForm";
import { registerQuestionCard } from "./transcriptQuestion";

type Props = ComponentProps<typeof ComposerQuestionForm> & {
  /** Reports whether any part of the card is inside the transcript's window. */
  onViewChange: (inView: boolean) => void;
};

/**
 * The open question as the last item of the latest turn, in the chat's own scroller and column.
 * It is never a virtual row, so scrolling it out of view keeps the same mounted form: the draft,
 * the step, the files and the keyboard stay with it. The scroller's follow rules find it here.
 */
export function TranscriptQuestionCard({ onViewChange, ...form }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // The follow rules read the card from a registry keyed by its scroller; it must be there before
  // the scroller measures the content this card adds.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the scroller's card registry in step with this mounted card
  useLayoutEffect(() => {
    const card = ref.current;
    const scroller = card?.closest<HTMLElement>(".agent-transcript");
    if (!card || !scroller) return;
    return registerQuestionCard(scroller, card);
  }, []);
  // The one observer of the card: it tells the pane when the reader has scrolled it out of view,
  // so the pane can offer the way back. Without a scroller or the API the card counts as in view.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps one IntersectionObserver on this card's visibility in its scroller
  useEffect(() => {
    const card = ref.current;
    const scroller = card?.closest<HTMLElement>(".agent-transcript");
    if (!card || !scroller || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) onViewChange(last.isIntersecting);
      },
      { root: scroller },
    );
    observer.observe(card);
    return () => {
      observer.disconnect();
      onViewChange(true);
    };
  }, [onViewChange]);
  return (
    <div ref={ref} data-transcript-question className="min-w-0 pt-1">
      <ComposerQuestionForm {...form} />
    </div>
  );
}
