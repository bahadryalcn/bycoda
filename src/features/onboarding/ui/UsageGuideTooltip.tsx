import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { X } from "../../../shared/ui/icons";
import { LiveText } from "../../../shared/ui/LiveText";
import type { TooltipRenderProps } from "react-joyride";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Heading } from "../../../shared/ui/Heading";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { tourMascotPose, type TourMascotPose } from "../model/tourMascot";
import wave from "../../../assets/onboarding/tour/wave.webp";
import point from "../../../assets/onboarding/tour/point.webp";
import think from "../../../assets/onboarding/tour/think.webp";
import typing from "../../../assets/onboarding/tour/type.webp";
import inspect from "../../../assets/onboarding/tour/inspect.webp";
import cheer from "../../../assets/onboarding/tour/cheer.webp";

const MASCOT: Record<TourMascotPose, string> = {
  wave,
  point,
  think,
  type: typing,
  inspect,
  cheer,
};

/**
 * The one tour card for every spotlight tour (first-run, "What's new" and the Guide's quick
 * tours). Joyride owns positioning, focus management and tour actions; Arc owns the controls.
 * One short step: progress, title, a sentence, an optional Try it (in `content`), Skip/Back/Next.
 */
const TABBABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), area[href], [tabindex]:not([tabindex="-1"]), [contenteditable]';

export function UsageGuideTooltip({
  backProps,
  closeProps,
  index,
  isLastStep,
  primaryProps,
  skipProps,
  size,
  step,
  tooltipProps,
}: TooltipRenderProps) {
  const card = useRef<HTMLElement>(null);
  // Focus lands on the primary action when a card opens or advances (a Try it button disappears
  // with its step). Tab wraps inside the card here while `overlay.ts` owns focus restoration.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Moves DOM focus to the new card's primary action after the step changes.
  useEffect(() => {
    const root = card.current;
    if (!root || root.contains(document.activeElement)) return;
    root.querySelector<HTMLElement>('[data-action="primary"]')?.focus({ preventScroll: true });
  }, [index]);
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const root = card.current;
    if (!root) return;
    const controls = [...root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)];
    if (!controls.length) return;
    const current = document.activeElement
      ? controls.indexOf(document.activeElement as HTMLElement)
      : -1;
    const next = event.shiftKey
      ? current <= 0
        ? controls.length - 1
        : current - 1
      : current < 0 || current + 1 >= controls.length
        ? 0
        : current + 1;
    event.preventDefault();
    controls[next]?.focus({ preventScroll: true });
  };
  return (
    <Text
      as="section"
      size="body"
      tone="primary"
      leading="normal"
      {...tooltipProps}
      onKeyDown={handleKeyDown}
      ref={card}
      {...surfaceAttributes(
        { variant: "floating", frame: "card", radius: "panel" },
        "bycoda-arc usage-guide-panel usage-guide-panel--compact",
      )}
      data-joyride-step={index}
      aria-labelledby="usage-guide-title"
      aria-describedby="usage-guide-description"
    >
      <Text
        as="header"
        size="caption"
        tone="secondary"
        leading="normal"
        className="usage-guide-toolbar"
      >
        <span className="usage-guide-progress-count" aria-hidden="true">
          {t("{p0} / {p1}", { p0: index + 1, p1: size })}
        </span>
        <LiveText className="sr-only" text={t("Step {p0} of {p1}", { p0: index + 1, p1: size })} />
        <Button
          {...closeProps}
          variant="ghost"
          iconOnly
          label={closeProps["aria-label"] ?? closeProps.title ?? t("Close")}
        >
          <X className="icon-md" aria-hidden="true" />
        </Button>
      </Text>
      <ScrollArea gutter="stable" className="usage-guide-scroll" key={index}>
        <div className="usage-guide-card-body">
          <img
            src={
              MASCOT[
                tourMascotPose(
                  (step.data as { mascot?: TourMascotPose } | undefined)?.mascot,
                  index,
                  isLastStep,
                )
              ]
            }
            alt=""
            width={64}
            height={112}
            draggable={false}
            className="usage-guide-mascot"
          />
          <div className="usage-guide-card-text">
            <Heading
              size="page"
              level={2}
              id="usage-guide-title"
              className="usage-guide-tour-title ui-compact-title"
            >
              {step.title}
            </Heading>
            {step.content}
          </div>
        </div>
      </ScrollArea>
      <footer className="usage-guide-footer">
        {size > 1 && !isLastStep ? (
          <Button
            {...withoutTitle(skipProps)}
            variant="ghost"
            size="sm"
            className="usage-guide-skip"
          >
            {t("Skip tour")}
          </Button>
        ) : null}
        <div className="usage-guide-actions">
          {size > 1 ? (
            <Button
              {...withoutTitle(backProps)}
              variant="secondary"
              size="sm"
              disabled={index === 0}
              disabledReason={t("This is the first step.")}
            >
              {t("Back")}
            </Button>
          ) : null}
          <Button {...withoutTitle(primaryProps)} size="sm">
            {isLastStep ? t("Done") : t("Next")}
          </Button>
        </div>
      </footer>
    </Text>
  );
}

/**
 * Joyride puts a `title` on its action props; the shared `Button` turns `title` into a tooltip
 * that only repeats the visible label, so the tour drops it.
 */
function withoutTitle<T extends { title?: string }>(props: T): Omit<T, "title"> {
  const { title: _title, ...rest } = props;
  return rest;
}
