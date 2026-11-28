import { surfaceAttributes } from "../../../shared/ui/Surface";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import type { DeviceAction } from "../types";
import { useId, useState } from "react";
import {
  Crosshair,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Settings,
  Smartphone,
  Terminal,
} from "../../../shared/ui/icons";

type Action = {
  loading?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onClick: () => void;
};

/**
 * The device rail's overflow: fold postures, conversation and setup actions, then an Advanced
 * section with keyboard-reachable coordinate input and the last action's raw result. Inspection
 * and zoom live on the rail itself.
 */
export function DeviceOptionsMenu({
  coordinates,
  addDevice,
  output,
  onSetup,
  fold,
}: {
  coordinates: Action;
  addDevice?: Action;
  output?: () => void;
  onSetup: () => void;
  fold?: {
    loading: boolean;
    disabled: boolean;
    disabledReason?: string;
    onFold: (posture: Extract<DeviceAction, { type: "fold" }>["posture"]) => void;
  };
}) {
  useLocale();
  const advancedLabel = useId();
  const [foldPosture, setFoldPosture] =
    useState<Extract<DeviceAction, { type: "fold" }>["posture"]>();
  const foldDevice = (posture: Extract<DeviceAction, { type: "fold" }>["posture"]) => {
    setFoldPosture(posture);
    fold?.onFold(posture);
  };
  return (
    <>
      <div className="device-panel-menu-actions">
        {fold && (
          <>
            <Button
              variant="item"
              loading={fold.loading && foldPosture === "closed"}
              disabled={fold.disabled || fold.loading}
              disabledReason={fold.disabledReason}
              onClick={() => foldDevice("closed")}
              startIcon={<Minimize2 className="icon-sm" aria-hidden />}
            >
              {t("Fold device")}
            </Button>
            <Button
              variant="item"
              loading={fold.loading && foldPosture === "half-open"}
              disabled={fold.disabled || fold.loading}
              disabledReason={fold.disabledReason}
              onClick={() => foldDevice("half-open")}
              startIcon={<Smartphone className="icon-sm" aria-hidden />}
            >
              {t("Half-open device")}
            </Button>
            <Button
              variant="item"
              loading={fold.loading && foldPosture === "open"}
              disabled={fold.disabled || fold.loading}
              disabledReason={fold.disabledReason}
              onClick={() => foldDevice("open")}
              startIcon={<Maximize2 className="icon-sm" aria-hidden />}
            >
              {t("Unfold device")}
            </Button>
          </>
        )}
        {addDevice && (
          <Button
            variant="item"
            loading={addDevice.loading}
            disabled={addDevice.disabled}
            disabledReason={addDevice.disabledReason}
            onClick={addDevice.onClick}
            startIcon={<MessageSquarePlus className="icon-sm" aria-hidden />}
          >
            {t("Add device to conversation")}
          </Button>
        )}
        <Button
          variant="item"
          onClick={onSetup}
          startIcon={<Settings className="icon-sm" aria-hidden />}
        >
          {t("Setup and access")}
        </Button>
      </div>
      <div
        {...surfaceAttributes(
          { frame: "pane", edge: "block-start" },
          "device-panel-menu-actions device-panel-advanced",
        )}
        role="group"
        aria-labelledby={advancedLabel}
      >
        <SectionLabel variant="menu" id={advancedLabel}>
          {t("Advanced")}
        </SectionLabel>
        <Button
          variant="item"
          disabled={coordinates.disabled}
          disabledReason={coordinates.disabledReason}
          onClick={coordinates.onClick}
          startIcon={<Crosshair className="icon-sm" aria-hidden />}
        >
          {t("Press by coordinates")}
        </Button>
        {output && (
          <Button
            variant="item"
            onClick={output}
            startIcon={<Terminal className="icon-sm" aria-hidden />}
          >
            {t("Last action output")}
          </Button>
        )}
      </div>
    </>
  );
}
