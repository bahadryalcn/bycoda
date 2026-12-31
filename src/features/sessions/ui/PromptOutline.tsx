import { ClampText } from "../../../shared/ui/ClampText";
import { Text } from "../../../shared/ui/Text";
import "./PromptOutline.css";
import { Button } from "../../../shared/ui/Button";
import { useT } from "../../../shared/i18n";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useStableValue } from "../../../shared/hooks/useStableValue";
import { shallowArrayEqual } from "../model/stableBlocks";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import {
  activePromptId,
  barLift,
  barWindow,
  promptBlocks,
  promptLabel,
  promptPreview,
  NEAR_END_PX,
  RIPPLE_SPAN,
  type OutlineAnchor,
  type OutlineBand,
} from "../model/promptOutline";
import type { Block } from "../model/session";
import { Popover } from "../../../shared/ui/Popover";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { Menu } from "../../../shared/ui/icons";
import { observeResize } from "../../../shared/lib/observeResize";
import type { ExpandingButtonGroupItem } from "../../../shared/ui/ButtonGroup";

const OPEN_DELAY_MS = 25;
const SCROLL_INSET_PX = 8;
const POPOVER_WIDTH = 320;
const MIN_PROMPTS = 2;
const BAR_HEIGHT_PX = 2;
const BAR_WIDTH_PX = 11;
const BAR_WIDTH_LIFTED_PX = 24;
const BAR_OPACITY_IDLE = 0.4;
const BAR_OPACITY_LIT = 0.85;
const RIPPLE_STEP_MS = 18;
const BAR_GAP_PX = 10;
const BAR_GAP_MIN_PX = 1;
const BAR_STACK_MAX_PX = 330;
const BAR_STACK_PANE_SHARE = 0.75;
const SCROLLER = ".agent-transcript";
const TURN = ".transcript-turn";
// Delegation notices use their own attribute: `data-prompt-anchor` also starts the sent-prompt rise.
const ANCHOR = "[data-prompt-anchor], [data-outline-anchor]";

type Hover = { id: string; el: HTMLElement };
type StackLayout = {
  count: number;
  newestId: string | null;
  activeId: string | null;
  firstBarId: string;
  lastBarId: string;
  budget: number;
  stack: ReturnType<typeof barStack>;
};

type Props = {
  blocks: Block[];
  scope: RefObject<HTMLElement | null>;
  /** The transcript's scroller once it has mounted, which can trail the pane. */
  scroller?: HTMLElement | null;
  visible?: boolean;
  /** Renders the turn that holds the block. Returns false when the block is unknown. */
  revealBlock?: (blockId: string) => boolean;
  /** Tells the owner when the hover card needs the live reply text. */
  onOpenChange?: (open: boolean) => void;
  /** Below the rail's width the pane header gets a prompt menu instead (same prompts, same jump). */
  onTriggerChange?: (item: ExpandingButtonGroupItem | null) => void;
};

/** The rail hides below this container width (`@max-[58rem]` on the rail). */
const RAIL_MIN_REM = 58;

export const PromptOutline = memo(function PromptOutline({
  blocks,
  scope,
  scroller: mountedScroller,
  visible = true,
  revealBlock,
  onOpenChange,
  onTriggerChange,
}: Props) {
  const t = useT();
  // The same list while the prompts are the same: the rail bars below keep their render.
  const prompts = useStableValue(promptBlocks(blocks), shallowArrayEqual);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [stackBudget, setStackBudget] = useState(BAR_STACK_MAX_PX);
  const [lastLayout, setLastLayout] = useState<StackLayout | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    onOpenChange?.(open);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const frame = useRef<number | null>(null);
  const openTimer = useRef<number | null>(null);
  const pointerInside = useRef(false);
  const lastPromptId = useRef<string | null>(null);
  const lastId = prompts[prompts.length - 1]?.id ?? null;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the latest prompt id for measure(), which runs from scroll/frame callbacks outside render
  useEffect(() => {
    lastPromptId.current = lastId;
  }, [lastId]);

  const measure = () => {
    const scroller = scope.current?.querySelector<HTMLElement>(SCROLLER);
    if (!scroller) {
      setActiveId(null);
      return;
    }
    const viewport = scroller.getBoundingClientRect();
    // A hidden tab has zero-size boxes. The rule would then select the last prompt.
    if (viewport.height === 0) return;
    setStackBudget(Math.min(BAR_STACK_MAX_PX, Math.floor(viewport.height * BAR_STACK_PANE_SHARE)));
    // Streaming re-measures on every frame, and it almost always lands here:
    // pinned to the end, where the last prompt wins whatever the anchors say.
    // Answer from the block list and skip the walk.
    const distanceToEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (distanceToEnd <= NEAR_END_PX) {
      setActiveId(lastPromptId.current);
      return;
    }
    const anchors: OutlineAnchor[] = [];
    for (const el of scroller.querySelectorAll<HTMLElement>(ANCHOR)) {
      const id = el.dataset.promptAnchor ?? el.dataset.outlineAnchor;
      if (id) anchors.push({ id, ...promptBand(el, viewport) });
    }
    setActiveId(
      activePromptId({ top: viewport.top, bottom: viewport.bottom }, anchors, distanceToEnd),
    );
  };

  // Stable without the compiler too: the scroll and resize subscriptions below depend on it.
  const schedule = useStableCallback(() => {
    if (frame.current != null) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      measure();
    });
  });

  useEffect(() => {
    const scroller = mountedScroller ?? scope.current?.querySelector<HTMLElement>(SCROLLER);
    if (!scroller) return;
    scroller.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(scroller);
    // Content growth moves the anchors without a scroll event.
    const content =
      scroller.querySelector("[data-transcript-content]") ?? scroller.firstElementChild;
    if (content) observer.observe(content);
    schedule();
    return () => {
      scroller.removeEventListener("scroll", schedule);
      observer.disconnect();
      if (frame.current != null) {
        window.cancelAnimationFrame(frame.current);
        frame.current = null;
      }
    };
  }, [mountedScroller, schedule, scope]);

  useEffect(() => {
    schedule();
  }, [schedule, blocks, visible]);

  const cancelOpen = () => {
    if (openTimer.current == null) return;
    window.clearTimeout(openTimer.current);
    openTimer.current = null;
  };
  useEffect(() => cancelOpen, []);
  // A container query hides the rail in narrow panes. WebKit sends no
  // mouseleave or blur when the hovered or focused bar stops rendering, so
  // close the card once the rail has no boxes left.
  useEffect(() => {
    const el = rail.current;
    if (!el || (!open && !hover)) return;
    const observer = new ResizeObserver(() => {
      if (el.getClientRects().length > 0) return;
      if (openTimer.current != null) {
        window.clearTimeout(openTimer.current);
        openTimer.current = null;
      }
      setHover(null);
      setOpen(false);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, hover]);

  /** The ripple follows the pointer at once. The card waits out a pass-through. */
  const hoverBar = (id: string, el: HTMLElement) => {
    setHover({ id, el });
    if (open || openTimer.current != null) return;
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null;
      setOpen(true);
    }, OPEN_DELAY_MS);
  };
  const showBar = (id: string, el: HTMLElement) => {
    cancelOpen();
    setHover({ id, el });
    setOpen(true);
  };
  const close = () => {
    cancelOpen();
    setHover(null);
    setOpen(false);
  };

  const leaveRail = () => {
    pointerInside.current = false;
    // Keyboard focus holds the card open after the pointer moves away.
    if (keyboardFocused(rail.current)) return;
    close();
  };
  const blurRail = (event: ReactFocusEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    if (pointerInside.current) return;
    close();
  };

  const hoverId = hover?.id ?? null;
  const preview = hoverId ? promptPreview(blocks, hoverId) : null;

  // Stable: the bars are memoized, so their handlers must not change identity between events.
  const jumpTo = useStableCallback((id: string) => {
    const scroller = scope.current?.querySelector<HTMLElement>(SCROLLER);
    if (!scroller) return;
    // The transcript scrolls to the bottom on each streaming update until a
    // wheel-up event occurs. Send one, so the jump stays.
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    const escaped = CSS.escape(id);
    const selector = `[data-prompt-anchor="${escaped}"], [data-outline-anchor="${escaped}"]`;
    let anchor = scroller.querySelector<HTMLElement>(selector);
    if (!anchor && revealBlock?.(id)) {
      anchor = scroller.querySelector<HTMLElement>(selector);
    }
    if (!anchor) {
      scroller.scrollTop = 0;
      return;
    }
    const target = anchor.closest<HTMLElement>(TURN) ?? anchor;
    const align = () => {
      const delta =
        target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - SCROLL_INSET_PX;
      if (Math.abs(delta) > 2) scroller.scrollTop += delta;
    };
    align();
    // Turns that enter the screen get their real height. That can move the
    // target.
    window.requestAnimationFrame(align);
  });
  const enterBar = useStableCallback(hoverBar);
  const focusBar = useStableCallback((id: string, el: HTMLElement) => {
    setFocusId(id);
    // A click focuses the bar too, and the pointer already opened
    // the card. Only arrow keys and Tab open it from here.
    if (el.matches(":focus-visible")) showBar(id, el);
  });

  const [narrow, setNarrow] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  // Mirrors the rail's container query so the header menu shows exactly when the rail is hidden.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- resize observer on the transcript scope element
  useEffect(() => {
    const el = scope.current;
    if (!el) return;
    return observeResize(el, () =>
      setNarrow(
        el.clientWidth <
          RAIL_MIN_REM * parseFloat(getComputedStyle(document.documentElement).fontSize),
      ),
    );
  }, [scope]);
  const menuShown = !!onTriggerChange && visible && narrow && prompts.length >= MIN_PROMPTS;
  const menuLabel = t("Prompts");
  // Publishes the header action to the pane while the rail is hidden; removes it otherwise.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers the header action in the pane's action slot while mounted and unregisters on unmount
  useEffect(() => {
    if (!onTriggerChange) return;
    onTriggerChange(
      menuShown
        ? {
            id: "prompt-outline",
            label: menuLabel,
            icon: <Menu className="icon-sm" strokeWidth={1.5} />,
            render: (renderTrigger) =>
              renderTrigger({
                ref: setMenuAnchor,
                "aria-haspopup": "menu",
                "aria-expanded": menuOpen,
                onSelect: () => setMenuOpen((value) => !value),
              }),
          }
        : null,
    );
    return () => onTriggerChange(null);
  }, [onTriggerChange, menuShown, menuLabel, menuOpen]);
  const headerMenu =
    menuShown && menuOpen && menuAnchor ? (
      <DropdownMenu
        anchor={menuAnchor}
        label={menuLabel}
        size="lg"
        maxHeight={360}
        windowed
        initialActiveId={activeId ?? undefined}
        // Numbered single-line rows: the list scans like a table of contents, the current turn checked.
        items={prompts.map((prompt, index) => ({
          kind: "item" as const,
          id: prompt.id,
          label: promptLabel(prompt),
          icon: (
            <Text size="caption" tone="muted" className="tabular-nums">
              {index + 1}
            </Text>
          ),
          content: (
            <Text size="inherit" truncate className="min-w-0 flex-1">
              {promptLabel(prompt)}
            </Text>
          ),
          selectionRole: "radio" as const,
          checked: prompt.id === activeId,
        }))}
        onPick={jumpTo}
        onClose={() => setMenuOpen(false)}
      />
    ) : null;

  if (prompts.length < MIN_PROMPTS) return null;

  const activeIndex = prompts.findIndex((prompt) => prompt.id === activeId);
  // Keep bar positions stable while history is prepended around the same visible prompt.
  const offset = prompts.length - (lastLayout?.count ?? 0);
  const retained =
    lastLayout &&
    offset >= 0 &&
    lastLayout.newestId === lastId &&
    lastLayout.activeId === activeId &&
    lastLayout.budget === stackBudget &&
    prompts[lastLayout.stack.start + offset]?.id === lastLayout.firstBarId &&
    prompts[lastLayout.stack.end - 1 + offset]?.id === lastLayout.lastBarId;
  const stack = retained
    ? {
        start: lastLayout.stack.start + offset,
        end: lastLayout.stack.end + offset,
        gap: lastLayout.stack.gap,
      }
    : barStack(prompts.length, activeIndex >= 0 ? activeIndex : null, stackBudget);
  if (!retained || offset !== 0) {
    setLastLayout({
      count: prompts.length,
      newestId: lastId,
      activeId,
      firstBarId: prompts[stack.start].id,
      lastBarId: prompts[stack.end - 1].id,
      budget: stackBudget,
      stack,
    });
  }
  const bars = prompts.slice(stack.start, stack.end);
  const hoverIndex = hover ? bars.findIndex((bar) => bar.id === hover.id) : -1;
  // One tab stop for the whole rail. Arrow keys walk it from there.
  const tabId = [focusId, activeId].find((id) => bars.some((bar) => bar.id === id)) ?? bars[0].id;

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const from = bars.findIndex((bar) => bar.id === tabId);
    const next = bars[from + step];
    if (!next) return;
    setFocusId(next.id);
    rail.current?.querySelector<HTMLElement>(`[data-prompt-bar="${CSS.escape(next.id)}"]`)?.focus();
  };

  return (
    <>
      <div
        ref={rail}
        role="toolbar"
        aria-label={t("Prompts")}
        aria-orientation="vertical"
        style={
          {
            "--outline-width": `${BAR_WIDTH_LIFTED_PX}px`,
            "--outline-max-height": `${stackBudget}px`,
          } as React.CSSProperties
        }
        onMouseEnter={() => {
          pointerInside.current = true;
        }}
        onMouseLeave={leaveRail}
        onBlur={blurRail}
        onKeyDown={onKeyDown}
        className="absolute top-1/2 right-4 z-(--layer-pane-sheet) flex -translate-y-1/2 flex-col items-end w-(--outline-width) max-h-(--outline-max-height) @max-[58rem]:hidden"
      >
        <KeptPromptBars
          prompts={prompts}
          start={stack.start}
          end={stack.end}
          gap={stack.gap}
          activeId={activeId}
          tabId={tabId}
          hoverIndex={hoverIndex}
          onEnter={enterBar}
          onFocusBar={focusBar}
          onJump={jumpTo}
        />
        {open && preview && hoverIndex >= 0 ? (
          <Popover
            anchor={hover?.el ?? null}
            side="left"
            align="center"
            gap={10}
            width={POPOVER_WIDTH}
            solid
            onDismiss={close}
            aria-label={t("Prompt preview")}
            variant="panel"
            className="pointer-events-none flex flex-col gap-1 font-sans"
          >
            <Text as="p" size="body" tone="primary" weight="medium" leading="snug" truncate>
              {preview.title}
            </Text>
            {preview.reply ? (
              <ClampText
                as="p"
                lines={2}
                expandable={false}
                size="body"
                tone="secondary"
                leading="snug"
              >
                {[preview.reply, preview.detail].filter(Boolean).join(" ")}
              </ClampText>
            ) : null}
          </Popover>
        ) : null}
      </div>
      {headerMenu}
    </>
  );
});

/**
 * Hands React the same bars element while no bar input changed, so a tool step or streamed reply,
 * which changes the transcript but no prompt, skips the whole rail.
 */
function KeptPromptBars(props: ComponentProps<typeof PromptBars>) {
  return useStableValue(<PromptBars {...props} />, sameProps);
}

function sameProps(a: { props: object }, b: { props: object }): boolean {
  return shallowArrayEqual(Object.values(a.props), Object.values(b.props));
}

function PromptBars({
  prompts,
  start,
  end,
  gap,
  activeId,
  tabId,
  hoverIndex,
  onEnter,
  onFocusBar,
  onJump,
}: {
  prompts: readonly Block[];
  start: number;
  end: number;
  gap: number;
  activeId: string | null;
  tabId: string;
  hoverIndex: number;
  onEnter: (id: string, el: HTMLElement) => void;
  onFocusBar: (id: string, el: HTMLElement) => void;
  onJump: (id: string) => void;
}) {
  return prompts.slice(start, end).map((prompt, index) => {
    const label = promptLabel(prompt);
    const lift = barLift(index, hoverIndex);
    const distance = hoverIndex < 0 ? 0 : Math.abs(index - hoverIndex);
    // The pointer owns the fill while it is on the rail. Off the rail, the
    // fill goes back to marking the scroll position.
    const lit = hoverIndex >= 0 ? index === hoverIndex : prompt.id === activeId;
    return (
      <Button
        fullWidth
        iconOnly
        label={label}
        title=""
        variant="item"
        key={prompt.id}
        type="button"
        data-prompt-bar={prompt.id}
        tabIndex={prompt.id === tabId ? 0 : -1}
        aria-label={label}
        aria-current={prompt.id === activeId ? "true" : undefined}
        onMouseEnter={(event) => onEnter(prompt.id, event.currentTarget)}
        onFocus={(event) => onFocusBar(prompt.id, event.currentTarget)}
        onClick={() => onJump(prompt.id)}
        style={{ "--bar-pitch": `${BAR_HEIGHT_PX + gap}px` } as CSSProperties}
        className="prompt-outline-bar w-full shrink-0"
      >
        <span
          aria-hidden="true"
          style={
            {
              "--bar-height": `${BAR_HEIGHT_PX}px`,
              "--bar-width": `${BAR_WIDTH_PX + (BAR_WIDTH_LIFTED_PX - BAR_WIDTH_PX) * lift}px`,
              "--bar-opacity": lit ? BAR_OPACITY_LIT : BAR_OPACITY_IDLE,
              // The wave reaches the outer bars a beat after the hovered one.
              "--bar-delay": `${Math.min(distance, RIPPLE_SPAN) * RIPPLE_STEP_MS}ms`,
            } as CSSProperties
          }
          className="prompt-outline-mark rounded-full bg-(--ui-tone-neutral-solid) transition-[width,opacity] duration-200 ease-out"
        />
      </Button>
    );
  });
}

/** Clicking a bar focuses it as well. Only a keyboard focus holds the card open. */
function keyboardFocused(rail: HTMLElement | null): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && !!rail?.contains(el) && el.matches(":focus-visible");
}

/**
 * Loaded history retains real layout heights. Use one turn-box read for an
 * off-screen prompt, and the exact prompt box only while it is in view.
 */
function promptBand(anchor: HTMLElement, viewport: DOMRect): OutlineBand {
  const turn = anchor.closest<HTMLElement>(TURN) ?? anchor;
  const turnBox = turn.getBoundingClientRect();
  const onScreen = turnBox.bottom > viewport.top && turnBox.top < viewport.bottom;
  const box = turn !== anchor && onScreen ? anchor.getBoundingClientRect() : turnBox;
  return { top: box.top, bottom: box.bottom };
}

/** One bar per prompt while the bars fit the budget. The gap shrinks first. Past that, a window slides. */
function barStack(count: number, activeIndex: number | null, budget: number) {
  const fit = Math.max(1, Math.floor(budget / (BAR_HEIGHT_PX + BAR_GAP_MIN_PX)));
  const window_ = barWindow(count, activeIndex, fit);
  const shown = window_.end - window_.start;
  const gap =
    shown > 1
      ? Math.min(BAR_GAP_PX, Math.max(BAR_GAP_MIN_PX, Math.floor(budget / shown) - BAR_HEIGHT_PX))
      : 0;
  return { ...window_, gap };
}
