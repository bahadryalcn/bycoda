import { useRef, useState } from "react";
import { t } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { Popover } from "../../../shared/ui/Popover";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import type { BrowserColorScheme } from "../model/browserViewState";
import { BrowserViewportControls } from "./BrowserViewportControls";

/** Page dimensions and preview scale in one menu labelled with the current size; resize retains Host authority. */
export function BrowserViewportMenu({
  viewport,
  disabled,
  disabledReason,
  actualSize,
  canScale,
  onActualSizeChange,
  colorScheme,
  onColorSchemeChange,
  action,
  request,
}: {
  viewport: { width: number; height: number };
  disabled: boolean;
  disabledReason?: string;
  actualSize: boolean;
  canScale: boolean;
  onActualSizeChange: (actualSize: boolean) => void;
  /** Page color scheme; the control shows only when `onColorSchemeChange` is given (Host supports it). */
  colorScheme?: BrowserColorScheme;
  onColorSchemeChange?: (colorScheme: BrowserColorScheme) => void;
  action: (work: () => Promise<unknown>) => Promise<unknown>;
  request: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const dismiss = (reason: string) => {
    setOpen(false);
    if (reason === "escape" || reason === "close") anchor.current?.focus();
  };
  return (
    <>
      <Button
        ref={anchor}
        type="button"
        size="sm"
        variant="ghost"
        className="host-browser-viewport-trigger"
        label={t("Browser viewport")}
        selected={open}
        aria-haspopup="dialog"
        expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {viewport.width} × {viewport.height}
      </Button>
      {open ? (
        <Popover
          anchor={anchor}
          align="end"
          side="bottom"
          width={320}
          kind="dialog"
          initialFocus="input"
          aria-label={t("Browser viewport")}
          data-dialog-popover
          variant="panel"
          onDismiss={dismiss}
        >
          <SegmentedControl
            label={t("Preview")}
            size="sm"
            value={actualSize ? "actual" : "fit"}
            onValueChange={(value) => onActualSizeChange(value === "actual")}
            options={[
              { value: "fit", label: t("Fit preview"), disabled: !canScale },
              { value: "actual", label: t("Actual size"), disabled: !canScale },
            ]}
          />
          {onColorSchemeChange ? (
            <SegmentedControl
              label={t("Page appearance")}
              size="sm"
              value={colorScheme ?? "system"}
              disabled={disabled}
              onValueChange={(value) => onColorSchemeChange(value as BrowserColorScheme)}
              options={[
                { value: "light", label: t("Light") },
                { value: "dark", label: t("Dark") },
                { value: "system", label: t("System") },
              ]}
            />
          ) : null}
          <BrowserViewportControls
            key={`${viewport.width}x${viewport.height}`}
            viewport={viewport}
            disabled={disabled}
            disabledReason={disabledReason}
            onResize={(next) =>
              void action(async () => {
                await request("browser.resize", next);
                await request("browser.frame");
              }).catch(() => {})
            }
          />
        </Popover>
      ) : null}
    </>
  );
}
