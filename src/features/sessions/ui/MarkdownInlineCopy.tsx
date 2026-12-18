import {
  createContext,
  useEffect,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useT } from "../../../shared/i18n";
import { usePointContextMenu } from "../../../shared/ui/ContextMenu";
import { LiveText } from "../../../shared/ui/LiveText";
import { Popover } from "../../../shared/ui/Popover";
import { Text } from "../../../shared/ui/Text";

type CopyTarget = { element: HTMLElement; value: string };

export const MarkdownInlineCopyContext = createContext<
  ((event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void) | undefined
>(undefined);

/** Keep clipboard state and floating feedback outside the rendered Markdown cells. */
export function MarkdownInlineCopy(props: ComponentProps<"div">) {
  const t = useT();
  const feedback = useCopyFeedback();
  const [target, setTarget] = useState<CopyTarget>();
  const [link, setLink] = useState<CopyTarget>();

  const copy = (source: CopyTarget) => {
    if (feedback.copy(() => copyText(source.value))) setTarget(source);
  };
  const menu = usePointContextMenu({
    ariaLabel: t("Copy link"),
    items: [{ kind: "item", id: "copy", label: t("Copy link") }],
    onPick: () => {
      if (link?.element.isConnected && link.element.dataset.inlineCodeLink === link.value)
        copy(link);
    },
  });
  const handleCopy = useStableCallback(
    (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      const element = event.currentTarget;
      if (event.type === "click") {
        const value = element.dataset.inlineCodeValue;
        if (!value) return;
        const selection = event.detail > 0 ? element.ownerDocument.getSelection() : null;
        if (selection && !selection.isCollapsed && selection.containsNode(element, true)) return;
        copy({ element, value });
        return;
      }
      const value = element.dataset.inlineCodeLink;
      if (!value) return;
      if ("key" in event) {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        setLink({ element, value });
        menu.trigger?.onKeyDown(event);
      } else if (event.type === "contextmenu") {
        setLink({ element, value });
        menu.trigger?.onContextMenu(event);
      }
    },
  );
  const validTarget =
    target?.element.isConnected &&
    (target.element.dataset.inlineCodeValue ?? target.element.dataset.inlineCodeLink) ===
      target.value;
  const label = !validTarget
    ? ""
    : feedback.copied
      ? t("Copied")
      : feedback.failed
        ? t("Copy failed. Try again.")
        : "";
  const resetFeedback = feedback.reset;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens for Escape within the Markdown DOM while clipboard feedback is visible
  useEffect(() => {
    const element = target?.element.closest("[data-markdown-inline-copy]");
    if (!element || !label) return;
    const document = element.ownerDocument;
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && event.target instanceof Node && element.contains(event.target))
        resetFeedback();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [label, resetFeedback, target]);

  return (
    <MarkdownInlineCopyContext.Provider value={handleCopy}>
      <div {...props} data-markdown-inline-copy />
      {menu.menu}
      {label && target ? (
        <Popover
          anchor={target.element}
          side="top"
          gap={4}
          role="tooltip"
          passive
          restoreFocus={false}
          motion="none"
          className="pointer-events-none"
        >
          <Text size="caption" leading="tight" tone="primary" className="block px-2 py-0.5">
            {label}
          </Text>
        </Popover>
      ) : null}
      <LiveText text={label} className="sr-only" />
    </MarkdownInlineCopyContext.Provider>
  );
}
