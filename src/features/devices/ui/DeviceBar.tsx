import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { LiveText } from "../../../shared/ui/LiveText";
import { RefreshCw } from "../../../shared/ui/icons";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import type { DeviceSummary } from "../types";
import { DevicePicker } from "./DevicePicker";

/**
 * The header row while no device is chosen: the picker (or why there is none), then refresh and
 * any trailing action. A chosen device has no header; its rail carries the picker, so the whole
 * pane is left to the screen.
 */
export function DeviceBar({
  devices,
  selected,
  hostLabel,
  disabled,
  loading,
  discoveryFailed,
  refreshing,
  refreshDisabled,
  onSelect,
  onRefresh,
  children,
}: {
  devices: DeviceSummary[];
  selected: string;
  hostLabel?: string;
  disabled: boolean;
  loading: boolean;
  discoveryFailed: boolean;
  refreshing: boolean;
  refreshDisabled: boolean;
  onSelect: (id: string, booted: boolean) => void;
  onRefresh: () => void;
  children?: ReactNode;
}) {
  useLocale();
  const textOwnsLoading = !devices.length && loading;
  const refreshBusyDisabled = refreshDisabled || (refreshing && textOwnsLoading);
  return (
    <PaneHeader
      className="device-panel-bar"
      actions={
        <>
          <Button
            variant="ghost"
            iconOnly
            label={t("Refresh devices")}
            loading={refreshing && !textOwnsLoading}
            disabled={refreshBusyDisabled}
            disabledReason={
              refreshBusyDisabled ? t("Wait for the current device operation to finish") : undefined
            }
            onClick={onRefresh}
          >
            <RefreshCw className="icon-sm" aria-hidden />
          </Button>
          {children}
        </>
      }
    >
      {devices.length ? (
        <div className="device-panel-choice">
          <DevicePicker
            devices={devices}
            selected={selected}
            hostLabel={hostLabel}
            disabled={disabled}
            onSelect={onSelect}
          />
        </div>
      ) : (
        <LiveText
          size="caption"
          tone="secondary"
          leading="relaxed"
          text={loading ? t("Loading devices…") : discoveryFailed ? t("Unknown") : t("No devices")}
        />
      )}
    </PaneHeader>
  );
}
