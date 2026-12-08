import { useContext, useState } from "react";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Check } from "../../../shared/ui/icons";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import type { InlineChoiceOption } from "../model/inlineChoiceOptions";
import { TranscriptChoiceContext } from "./TranscriptChoiceContext";

/**
 * Renders a trailing plain-text option list (e.g. Antigravity's `[1] ... [2] ...` fallback) as
 * scannable, clickable cards that drop the chosen option directly into the chat composer.
 */
export function InlineChoiceList({
  options,
  onPick,
}: {
  options: readonly InlineChoiceOption[];
  onPick?: (text: string) => void;
}) {
  const t = useT();
  const contextPick = useContext(TranscriptChoiceContext);
  const handlePick = onPick ?? contextPick;
  const [selectedIndex, setSelectedIndex] = useState<string | null>(null);

  return (
    <Surface variant="card" padding="none" className="mt-3 overflow-hidden" data-inline-choices>
      <div {...surfaceAttributes({ dividers: "pane" }, "flex flex-col")}>
        {options.map((option) => {
          const selected = selectedIndex === option.index;
          const body = (
            <span className="flex min-w-0 flex-1 items-start gap-2.5 text-start">
              <Badge
                variant="count"
                size="xs"
                tone={selected ? "accent" : "neutral"}
                className="mt-0.5 shrink-0"
              >
                {selected ? <Check className="icon-xs" aria-hidden /> : option.index}
              </Badge>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <Text as="span" size="body" tone="primary" weight="medium" wrap="anywhere">
                    {option.title}
                  </Text>
                  {option.recommended ? (
                    <Badge tone="accent" size="xs">
                      {t("Recommended")}
                    </Badge>
                  ) : null}
                </span>
                {option.description ? (
                  <Text as="span" size="caption" tone="secondary" wrap="anywhere">
                    {option.description}
                  </Text>
                ) : null}
              </span>
            </span>
          );

          if (!handlePick) {
            return (
              <div key={option.index} data-choice-index={option.index} className="px-3 py-2">
                {body}
              </div>
            );
          }

          return (
            <Button
              key={option.index}
              type="button"
              variant="item"
              motion="none"
              pressed={selected}
              className="w-full justify-start whitespace-normal"
              data-choice-index={option.index}
              onClick={() => {
                setSelectedIndex(option.index);
                handlePick(option.insertText);
              }}
            >
              {body}
            </Button>
          );
        })}
      </div>
    </Surface>
  );
}
