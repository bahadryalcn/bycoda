import { useLayoutEffect, useState, type RefObject } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";

const HEADING_SELECTOR = '[data-streamdown="heading-2"], [data-streamdown="heading-3"]';
const MIN_REPLY_NAV_HEADINGS = 3;

type RenderedHeading = {
  text: string;
  element: HTMLElement;
};

/**
 * Direct jumps for settled replies with 3+ rendered h2/h3 headings.
 * Reads directly from the rendered DOM so every button jumps to the exact heading it names,
 * regardless of Markdown nesting (quotes, lists, Setext headings, or indented code).
 */
export function ReplySectionNav({
  text,
  containerRef,
}: {
  text: string;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const [headings, setHeadings] = useState<RenderedHeading[]>([]);
  // On the first commit this runs before the reply's own ref is attached; it then runs once more.
  const [attached, setAttached] = useState(false);

  // Before paint, so the row does not push the reply down after it is shown.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- collects rendered h2/h3 nodes from the settled reply DOM after Markdown commits
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root) return setAttached(true);
    const collect = () => {
      const found: RenderedHeading[] = [];
      for (const node of root.querySelectorAll<HTMLElement>(HEADING_SELECTOR)) {
        const label = node.textContent?.replace(/\s+/g, " ").trim() ?? "";
        if (label) found.push({ text: label, element: node });
      }
      setHeadings((current) =>
        current.length === found.length &&
        current.every((heading, i) => heading.element === found[i].element)
          ? current
          : found,
      );
    };
    collect();
    // A long reply mounts in batches and is marked busy until the last one.
    const mounting = () => root.querySelector('[aria-busy="true"]') !== null;
    if (!mounting()) return;
    const observer = new MutationObserver(() => {
      collect();
      if (!mounting()) observer.disconnect();
    });
    observer.observe(root, { childList: true, subtree: true, attributeFilter: ["aria-busy"] });
    return () => observer.disconnect();
  }, [text, containerRef, attached]);

  if (headings.length < MIN_REPLY_NAV_HEADINGS) return null;

  return (
    <nav
      aria-label={t("Reply sections")}
      className="mb-2 flex min-w-0 flex-wrap gap-1.5"
      data-reply-section-nav
    >
      {headings.map((heading, index) => (
        <Button
          key={`${index}:${heading.text}`}
          variant="outline"
          size="xs"
          motion="none"
          type="button"
          onClick={() => {
            // Leaves the end of the transcript, which otherwise pulls a keyboard jump back down.
            heading.element
              .closest(".agent-transcript")
              ?.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
            heading.element.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          className="min-w-0 max-w-full"
        >
          <Text as="span" size="caption" truncate>
            {heading.text}
          </Text>
        </Button>
      ))}
    </nav>
  );
}
