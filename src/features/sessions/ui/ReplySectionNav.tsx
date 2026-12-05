import { useEffect, useState, type RefObject } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Text } from "../../../shared/ui/Text";
import { ListBullet } from "../../../shared/ui/icons";

const HEADING_SELECTOR = '[data-streamdown="heading-2"], [data-streamdown="heading-3"]';
const MIN_REPLY_NAV_HEADINGS = 3;

type RenderedHeading = {
  text: string;
  element: HTMLElement;
};

/**
 * Compact collapsible section-jump strip for settled replies with 3+ rendered h2/h3 headings.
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
  const format = useFormat();
  const [open, setOpen] = useState(false);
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
    <div className="mb-2 min-w-0" data-reply-section-nav>
      <Disclosure
        variant="step"
        chevron="end"
        open={open}
        onOpenChange={setOpen}
        summaryLabel={
          open
            ? t("Hide sections")
            : t("Show {p0} sections", { p0: format.formatNumber(headings.length) })
        }
        summary={
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <ListBullet className="icon-xs shrink-0" aria-hidden />
            <Text size="caption" weight="medium" tone="muted">
              {t("Sections ({p0})", { p0: format.formatNumber(headings.length) })}
            </Text>
          </span>
        }
      >
        {open ? (
          <nav aria-label={t("Reply sections")} className="flex flex-wrap gap-1.5 pt-1 pb-1.5">
            {headings.map((heading, index) => (
              <Button
                key={`${index}:${heading.text}`}
                variant="chip"
                size="xs"
                motion="none"
                type="button"
                onClick={() =>
                  heading.element.scrollIntoView({ behavior: "smooth", block: "start" })
                }
                className="max-w-full"
              >
                <Text as="span" size="caption" truncate>
                  {heading.text}
                </Text>
              </Button>
            ))}
          </nav>
        ) : null}
      </Disclosure>
    </div>
  );
}
