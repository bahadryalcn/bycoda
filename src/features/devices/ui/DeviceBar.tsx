import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { LiveText } from "../../../shared/ui/LiveText";
import { RefreshCw } from "../../../shared/ui/icons";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { kindLabel, platformLabel, platformVersionLabel, stateLabel } from "../model/deviceLabels";
import type { DeviceSummary } from "../types";
import { DevicePlatformIcon } from "./DevicePlatformIcon";

/**
 * The panel's one header row: the device picker (platform glyph, green while the device
 * runs), then refresh and any trailing action. Device facts live in the picker rows and
 * the trigger's tooltip, not as text beside it.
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
  const device = devices.find((item) => item.id === selected);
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
          <SearchableSelect
            hideLabel
            tooltip={device ? [hostLabel, device.id].filter(Boolean).join(", ") : undefined}
            label={t("Selected device")}
            value={selected}
            disabled={disabled}
            placeholder={t("Select a device")}
            searchPlaceholder={t("Search devices by name or ID")}
            emptyLabel={t("No matching devices")}
            onChange={(id) => {
              if (id !== selected) onSelect(id, !!devices.find((item) => item.id === id)?.booted);
            }}
            options={devices.map((item) => ({
              value: item.id,
              label: item.name,
              icon: (
                <DevicePlatformIcon
                  platform={item.platform}
                  active={item.booted}
                  label={`${platformLabel(item.platform)}, ${stateLabel(item)}`}
                />
              ),
              description: `${platformVersionLabel(item)}, ${kindLabel(item)}`,
              meta: stateLabel(item),
              keywords: `${item.id} ${kindLabel(item)} ${item.version}`,
            }))}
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
