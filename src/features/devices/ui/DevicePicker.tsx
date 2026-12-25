import type { ReactElement } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import {
  SearchableSelect,
  type SearchableSelectTriggerRender,
} from "../../../shared/ui/SearchableSelect";
import { Button } from "../../../shared/ui/Button";
import { kindLabel, platformLabel, platformVersionLabel, stateLabel } from "../model/deviceLabels";
import type { DeviceSummary } from "../types";
import { DevicePlatformIcon } from "./DevicePlatformIcon";

/** The device list, opened from the header row or, while a screen shows, from the control rail. */
export function DevicePicker({
  devices,
  selected,
  hostLabel,
  disabled,
  onSelect,
  rail,
}: {
  devices: DeviceSummary[];
  selected: string;
  hostLabel?: string;
  disabled: boolean;
  onSelect: (id: string, booted: boolean) => void;
  /** Icon-only trigger for the rail; its list also carries the refresh the header row shows. */
  rail?: { refreshing: boolean; refreshDisabled: boolean; onRefresh: () => void };
}) {
  useLocale();
  const device = devices.find((item) => item.id === selected);
  const facts = device ? [hostLabel, device.id].filter(Boolean).join(", ") : undefined;
  const railTrigger = ({ props }: SearchableSelectTriggerRender): ReactElement => (
    <Button
      {...props}
      variant="ghost"
      iconOnly
      label={props["aria-label"]}
      loading={rail?.refreshing}
    >
      {device ? (
        <DevicePlatformIcon
          platform={device.platform}
          active={device.booted}
          label={`${platformLabel(device.platform)}, ${stateLabel(device)}`}
        />
      ) : null}
    </Button>
  );
  return (
    <SearchableSelect
      hideLabel
      side={rail ? "left" : undefined}
      tooltip={
        rail && device
          ? { label: device.name, details: facts ? [facts] : undefined, side: "left" }
          : facts
      }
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
      renderTrigger={rail ? railTrigger : undefined}
      footer={
        rail
          ? ({ close }) => (
              <Button
                variant="ghost"
                size="sm"
                disabled={rail.refreshDisabled}
                disabledReason={t("Wait for the current device operation to finish")}
                onClick={() => {
                  close();
                  rail.onRefresh();
                }}
              >
                {t("Refresh devices")}
              </Button>
            )
          : undefined
      }
    />
  );
}
