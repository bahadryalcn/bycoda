import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useT } from "../../shared/i18n";
import { PRODUCT_IDENTITY } from "../../shared/lib/productIdentity";
import { BrandMark } from "../../shared/ui/BrandMark";
import { Button } from "../../shared/ui/Button";
import { Text } from "../../shared/ui/Text";
import { Search } from "../../shared/ui/icons";
import { Spinner } from "../../shared/ui/Spinner";
import { IS_MAC } from "../../platform/tauri/platform";
import { useKeybindingShortcut } from "../../features/settings/model/useKeybindingShortcut";
import { toggleAppMenuAt } from "./MenuBar";

const WINDOW_DRAG_THRESHOLD_PX = 4;

/**
 * The bycoda mark in the window title bar, with its wordmark while the project rail is
 * expanded. Where the window has no native menu bar (Windows, Linux) clicking the lockup opens
 * the application menus and dragging it moves the window so full tab bars keep a grab handle;
 * on macOS it sits inside the native drag region as identity only.
 */
export function TitleBarBrand({ wordmark }: { wordmark: boolean }) {
  const t = useT();
  const [dragging, setDragging] = useState(false);
  const dragCleanup = useRef<(() => void) | undefined>(undefined);
  const suppressClick = useRef(false);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- removes active window-drag pointer listeners if the title bar unmounts mid-gesture
  useEffect(() => () => dragCleanup.current?.(), []);

  const beginDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    suppressClick.current = false;
    dragCleanup.current?.();
    const { clientX, clientY, pointerId } = event;
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", cleanup);
      dragCleanup.current = undefined;
    };
    const end = (up: globalThis.PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      cleanup();
      setDragging(false);
    };
    const move = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (!(next.buttons & 1)) {
        cleanup();
        setDragging(false);
        return;
      }
      if (Math.hypot(next.clientX - clientX, next.clientY - clientY) < WINDOW_DRAG_THRESHOLD_PX)
        return;
      cleanup();
      suppressClick.current = true;
      setDragging(true);
      let draggingWindow: Promise<void>;
      try {
        draggingWindow = getCurrentWindow().startDragging();
      } catch {
        draggingWindow = Promise.resolve();
      }
      void draggingWindow
        .catch(() => {})
        .finally(() => {
          setDragging(false);
          window.setTimeout(() => {
            suppressClick.current = false;
          }, 0);
        });
    };
    dragCleanup.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", cleanup);
  };

  const lockup = (
    <span className="bycoda-title-lockup">
      <BrandMark
        variant="smallMark"
        className="bycoda-title-mark"
        alt={IS_MAC ? PRODUCT_IDENTITY.displayName : ""}
        draggable={false}
      />
      {wordmark ? (
        <BrandMark
          variant="wordmark"
          className="bycoda-brand-lettering bycoda-title-wordmark"
          draggable={false}
        />
      ) : null}
    </span>
  );
  if (IS_MAC) {
    return (
      <span data-title-brand className="flex shrink-0 select-none items-center px-1">
        {lockup}
      </span>
    );
  }
  return (
    <Button
      data-title-brand
      data-app-menu-entry
      data-dragging={dragging ? "true" : undefined}
      tooltip={t("Application menu")}
      aria-label={t("Application menu")}
      shortcut="Alt"
      variant="ghost"
      motion="none"
      type="button"
      aria-haspopup="menu"
      data-tauri-drag-region="false"
      onPointerDown={beginDrag}
      onClick={(event) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          return;
        }
        toggleAppMenuAt(event.currentTarget);
      }}
      className="shrink-0"
    >
      {lockup}
    </Button>
  );
}

/**
 * The global Search in the window title bar. A full field while the bar has room; the label
 * and shortcut drop below the title bar's narrow width (see bycoda.css) and the icon stays.
 */
export function TitleBarSearch({
  active,
  pending,
  onClick,
}: {
  active: boolean;
  pending?: boolean;
  onClick: () => void;
}) {
  const t = useT();
  const shortcut = useKeybindingShortcut("App: Search");
  return (
    <Button
      data-title-search
      aria-busy={pending || undefined}
      tooltip={t("Search")}
      tooltipWhen="overflow"
      aria-label={t("Search")}
      shortcut={shortcut}
      selected={active}
      variant="secondary"
      motion="none"
      type="button"
      data-tauri-drag-region="false"
      onClick={onClick}
      className="bycoda-title-search flex shrink-0 items-center gap-2"
    >
      {pending ? (
        <Spinner tone="secondary" />
      ) : (
        <Search className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />
      )}
      <Text
        data-title-search-label
        size="caption"
        tone="secondary"
        weight="medium"
        leading="tight"
        truncate
        className="min-w-0 flex-1 text-start"
      >
        {t("Search")}
      </Text>
      {shortcut ? (
        <Text
          data-title-search-shortcut
          data-tooltip-shortcut=""
          aria-hidden
          size="caption"
          tone="secondary"
          className="shrink-0"
        >
          {shortcut}
        </Text>
      ) : null}
    </Button>
  );
}
