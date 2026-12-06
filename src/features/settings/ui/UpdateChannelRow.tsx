import { useEffect, useState, useSyncExternalStore } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { t, useLocale } from "../../../shared/i18n";
import {
  loadUpdateChannel,
  saveUpdateChannel,
  subscribeUpdateChannel,
} from "../model/updateChannel";
import { Row, Toggle, useConfirmedPreferences } from "../../../shared/ui/settings";

/** Opt-in to the preview feed; the updater re-checks as soon as the choice changes. */
export function UpdateChannelRow({ version: passedVersion }: { version?: string }) {
  useLocale();
  const [readVersion, setReadVersion] = useState<string>();
  const { commit, pending, feedback } = useConfirmedPreferences();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads app version only when UpdateChannelRow is mounted without a parent-supplied version.
  useEffect(() => {
    if (passedVersion !== undefined) return;
    let cancelled = false;
    getVersion()
      .then((value) => {
        if (!cancelled) setReadVersion(value);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [passedVersion]);
  const version = passedVersion ?? readVersion;
  const channel = useSyncExternalStore(subscribeUpdateChannel, () => loadUpdateChannel(version));
  const defaultChannel = loadUpdateChannel(version);
  const label = t("Preview updates");
  const change = (next: boolean) => {
    const target = next ? "preview" : "stable";
    commit("update-channel", {
      write: () => {
        saveUpdateChannel(target);
      },
      verify: () => loadUpdateChannel(version) === target,
    });
  };
  return (
    <Row
      id="update-channel"
      label={label}
      modified={
        channel !== (version?.includes("-") ? "preview" : "stable") && channel === defaultChannel
      }
      onReset={() => change(version?.includes("-") ?? false)}
      feedback={feedback("update-channel")}
      description={t(
        "Signed preview builds may include unfinished features. Switch off to wait for the next stable release.",
      )}
    >
      <Toggle
        label={label}
        on={channel === "preview"}
        disabled={pending("update-channel")}
        onChange={change}
      />
    </Row>
  );
}
