import { useEffect, useState, type RefObject } from "react";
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

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- collects rendered h2/h3 nodes from the settled reply DOM after Markdown commits
  useEffect(() => {
    const root = containerRef.current;
    if (!root) {
      setHeadings([]);
      return;
    }
    const found: RenderedHeading[] = [];
    for (const node of root.querySelectorAll<HTMLElement>(HEADING_SELECTOR)) {
      const label = node.textContent?.replace(/\s+/g, " ").trim() ?? "";
      if (label) found.push({ text: label, element: node });
    }
    setHeadings(found);
  }, [text, containerRef]);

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
          onClick={() => heading.element.scrollIntoView({ behavior: "smooth", block: "start" })}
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
