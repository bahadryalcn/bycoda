// @vitest-environment happy-dom
import { act, createElement, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACTIONS, EVENTS, STATUS, type Controls, type EventData, type Props } from "react-joyride";
import GuidedTour from "./GuidedTour";
import UsageGuideDialog from "./UsageGuideDialog";
import { saveKeybindingOverride } from "../../settings/model/settings";
import { setLanguagePreference } from "../../../shared/i18n";
import { Modal } from "../../../shared/ui/Modal";
import { hasActiveOverlay, overlayContainsTarget, useOverlay } from "../../../shared/ui/overlay";

let joyride: Props;
vi.mock("react-joyride", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-joyride")>();
  return {
    ...actual,
    Joyride: (props: Props) => {
      joyride = props;
      const current = props.steps[props.stepIndex ?? 0];
      const node = createElement(
        "div",
        { "data-testid": "joyride-tooltip" },
        current.title,
        current.content,
      );
      if (props.portalElement instanceof HTMLElement) {
        return createPortal(node, props.portalElement);
      }
      return node;
    },
  };
});
let root: Root;
let container: HTMLDivElement;
const onClose = vi.fn();
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  onClose.mockClear();
  await setLanguagePreference("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(UsageGuideDialog, { onClose })));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});
async function event(data: Partial<EventData>) {
  await act(async () =>
    joyride.onEvent?.(
      {
        index: joyride.stepIndex ?? 0,
        status: STATUS.RUNNING,
        action: ACTIONS.NEXT,
        type: EVENTS.STEP_AFTER,
        ...data,
      } as EventData,
      {} as Controls,
    ),
  );
}
it("spotlights the active composer when workspace and guide mount in the same commit", async () => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    { width: 200, height: 40 },
  ] as unknown as DOMRectList);
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement("div", { "data-usage-guide": "composer" }),
        createElement("div", {
          "data-usage-guide": "composer",
          "data-usage-guide-active": "true",
        }),
        createElement(UsageGuideDialog, { onClose }),
      ),
    ),
  );
  const composer = container.querySelector('[data-usage-guide-active="true"]');
  expect(joyride.steps[0].target).toBe(composer);
  expect(joyride.steps[0].placement).toBe("auto");
});
it("teaches queue and stop even without a project and finishes without session actions", async () => {
  expect(container.textContent).toContain("Shift+Enter adds a new line");
  expect(joyride.steps[0].target).toBe(document.body);
  expect(joyride.steps[0].placement).toBe("center");
  expect(joyride.options?.blockTargetInteraction).toBe(true);
  expect(joyride.options?.closeButtonAction).toBe("skip");
  expect(joyride.options?.overlayClickAction).toBe(false);
  await event({});
  expect(container.textContent).toContain("Queued messages run in order");
  await event({});
  expect(container.textContent).toContain("Interrupting pauses the queue");
  expect(container.textContent).toContain("Stopping does not undo file changes");
  await event({ action: ACTIONS.PREV });
  expect(container.textContent).toContain("Queued messages run in order");
  await event({ index: 3 });
  expect(container.textContent).toContain("current shortcuts");
  await event({ status: STATUS.FINISHED, type: EVENTS.TOUR_END });
  expect(onClose).toHaveBeenCalledOnce();
});
it("updates custom and disabled shortcuts while open", async () => {
  await event({});
  await act(async () =>
    saveKeybindingOverride("Composer: Queue Message", {
      shortcut: "Control+Option+Shift+KeyY",
    }),
  );
  expect(container.querySelector("kbd")?.textContent).toContain("Y");
  await act(async () => saveKeybindingOverride("Composer: Queue Message", { disabled: true }));
  expect(container.querySelector("kbd")).toBeNull();
  expect(container.querySelector("dd")?.textContent).toBe("Disabled");
});
it("closes when Done emits the final controlled step event before tour end", async () => {
  await event({ index: 3 });
  expect(joyride.stepIndex).toBe(4);
  await event({ action: ACTIONS.NEXT, type: EVENTS.STEP_AFTER });
  expect(onClose).toHaveBeenCalledOnce();
  await event({ status: STATUS.FINISHED, type: EVENTS.TOUR_END });
  expect(onClose).toHaveBeenCalledOnce();
});
it("renders Turkish copy and closes on skip once", async () => {
  await act(async () => setLanguagePreference("tr"));
  expect(container.textContent).toContain("Oturum başlat");
  await event({});
  expect(container.textContent).toContain("Kuyruktaki mesajlar");
  expect(joyride.locale?.skip).toBe("Rehberi kapat");
  await event({
    status: STATUS.SKIPPED,
    action: ACTIONS.SKIP,
    type: EVENTS.TOUR_END,
  });
  await event({
    status: STATUS.SKIPPED,
    action: ACTIONS.SKIP,
    type: EVENTS.TOUR_END,
  });
  expect(onClose).toHaveBeenCalledOnce();
});
it("registers the overlay and consumes Escape before session listeners", async () => {
  expect(hasActiveOverlay()).toBe(true);
  const underlying = vi.fn();
  window.addEventListener("keydown", underlying);
  const key = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => window.dispatchEvent(key));
  expect(key.defaultPrevented).toBe(true);
  expect(underlying).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
  window.removeEventListener("keydown", underlying);
  await act(async () => root.unmount());
  expect(hasActiveOverlay()).toBe(false);
  root = createRoot(container);
});

it("scopes overlay and Joyride portal to the tour root and restores focus across triggers, fallbacks, hub return, and unrelated overlays", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // 1. Real portal containment: UsageGuideDialog passes its own tour root to Joyride.
  const tourRoot = container.querySelector<HTMLElement>('[data-usage-guide-running="true"]')!;
  expect(tourRoot).toBeTruthy();
  expect(joyride.portalElement).toBe(tourRoot);
  expect(joyride.portalElement).not.toBe(document.body);
  expect(tourRoot.contains(document.querySelector('[data-testid="joyride-tooltip"]'))).toBe(true);
  expect(joyride.options?.disableFocusTrap).toBe(true);
  expect(joyride.options?.dismissKeyAction).toBe(false);

  // Unmount default render before mounting interactive harness.
  await act(async () => root.unmount());
  root = createRoot(container);

  // 2. Surviving trigger + disappearing menu trigger with surviving fallback + unrelated overlay ownership.
  let openGuide!: () => void;
  let openFromMenu!: () => void;
  let openSpotlight!: () => void;
  let openTour!: () => void;
  let openUnrelated!: () => void;
  let unrelatedId: symbol | null = null;
  function TestMenu({ onClose, onLaunch }: { onClose: () => void; onLaunch: () => void }) {
    const ref = useRef<HTMLDivElement | null>(null);
    useOverlay(ref, false, onClose, true);
    return createElement(
      "div",
      { ref },
      createElement("button", { id: "menu-launch", onClick: onLaunch }, "Launch guide"),
    );
  }
  function TestPopover({ onClose }: { onClose: () => void }) {
    const ref = useRef<HTMLDivElement | null>(null);
    unrelatedId = useOverlay(ref, false, onClose, true);
    return createElement(
      "div",
      { ref, id: "unrelated-popover" },
      createElement("button", { id: "unrelated-btn" }, "Inside unrelated"),
    );
  }
  function Harness() {
    const [menuOpen, setMenuOpen] = useState(false);
    const [view, setView] = useState<"idle" | "guide" | "hub" | "spotlight" | "tour">("idle");
    const [unrelated, setUnrelated] = useState(false);
    openGuide = () => setView("guide");
    openFromMenu = () => setMenuOpen(true);
    openSpotlight = () => setView("hub");
    openTour = () => setView("tour");
    openUnrelated = () => setUnrelated(true);
    return createElement(
      "div",
      null,
      createElement("button", { id: "direct-trigger", onClick: () => setView("guide") }, "Direct"),
      createElement(
        "button",
        { id: "menu-trigger", onClick: () => setMenuOpen(true) },
        "Menu trigger",
      ),
      createElement(
        "button",
        { id: "unrelated-trigger", onClick: () => setUnrelated(true) },
        "Unrelated",
      ),
      menuOpen &&
        createElement(TestMenu, {
          onClose: () => setMenuOpen(false),
          onLaunch: () => {
            setMenuOpen(false);
            setView("guide");
          },
        }),
      unrelated && createElement(TestPopover, { onClose: () => setUnrelated(false) }),
      view === "guide" && createElement(UsageGuideDialog, { onClose: () => setView("idle") }),
      view === "hub" &&
        createElement(Modal, {
          title: "Guide hub",
          onClose: () => setView("idle"),
          children: createElement(
            "button",
            { id: "hub-show-me", onClick: () => setView("spotlight") },
            "Show me",
          ),
        }),
      view === "spotlight" &&
        createElement(UsageGuideDialog, {
          stepId: "chat-start",
          onClose: () => setView("hub"),
        }),
      view === "tour" &&
        createElement(GuidedTour, {
          steps: [{ id: "step-1", title: "Step 1", body: "Welcome", targets: [] }],
          projectCwd: "/workspace",
          onEnd: () => setView("idle"),
        }),
    );
  }

  await act(async () => root.render(createElement(Harness)));

  // 2a. Surviving trigger: Escape returns focus to #direct-trigger.
  const direct = container.querySelector<HTMLButtonElement>("#direct-trigger")!;
  direct.focus();
  await act(async () => openGuide());
  expect(joyride.portalElement).toBe(container.querySelector('[data-usage-guide-running="true"]'));
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(document.activeElement).toBe(direct);

  // 2b. Disappearing menu item with surviving menu trigger fallback.
  const menuTrigger = container.querySelector<HTMLButtonElement>("#menu-trigger")!;
  menuTrigger.focus();
  await act(async () => openFromMenu());
  const menuLaunch = container.querySelector<HTMLButtonElement>("#menu-launch")!;
  menuLaunch.focus();
  await act(async () => menuLaunch.click());
  expect(container.querySelector("#menu-launch")).toBeNull();
  // Done closes the guide and returns focus to menuTrigger (surviving fallback).
  await event({ status: STATUS.FINISHED, type: EVENTS.TOUR_END });
  expect(document.activeElement).toBe(menuTrigger);

  // 2c. Spotlight return to GuideHub keeps focus inside reopened hub modal.
  direct.focus();
  await act(async () => openSpotlight());
  const showMe = document.querySelector<HTMLButtonElement>("#hub-show-me")!;
  showMe.focus();
  await act(async () => showMe.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  const reopenedHub = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(reopenedHub).toBeTruthy();
  expect(reopenedHub.contains(document.activeElement)).toBe(true);
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );

  // 2d. GuidedTour also scopes portalElement and overlay root, and does not capture unrelated overlays.
  direct.focus();
  await act(async () => openTour());
  const guidedRoot = container.querySelector<HTMLElement>('[data-usage-guide-running="true"]')!;
  expect(guidedRoot).toBeTruthy();
  expect(joyride.portalElement).toBe(guidedRoot);
  expect(joyride.portalElement).not.toBe(document.body);
  expect(guidedRoot.contains(document.querySelector('[data-testid="joyride-tooltip"]'))).toBe(true);

  const unrelatedTrigger = container.querySelector<HTMLButtonElement>("#unrelated-trigger")!;
  unrelatedTrigger.focus();
  await act(async () => openUnrelated());
  expect(overlayContainsTarget(unrelatedId!, container.querySelector("#unrelated-btn")!)).toBe(
    true,
  );
  expect(overlayContainsTarget(unrelatedId!, guidedRoot)).toBe(false);
  // Closing unrelated overlay returns focus to unrelatedTrigger (not stolen by tour).
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(document.activeElement).toBe(unrelatedTrigger);

  // Closing GuidedTour via Escape returns focus to direct trigger (if focus is inside tour).
  const tourEl = guidedRoot.querySelector<HTMLElement>('[data-testid="joyride-tooltip"]')!;
  tourEl.tabIndex = -1;
  tourEl.focus();
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(document.activeElement).toBe(direct);

  vi.unstubAllGlobals();
});
