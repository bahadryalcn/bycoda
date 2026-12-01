import { useEffect, useState } from "react";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { localVoiceBackend, type VoiceRuntimeConfig } from "../model/localVoiceClient";

/**
 * Whether the recognizer for live words is installed on this computer; undefined while it
 * is checked. The check only looks. It never installs, downloads or starts anything.
 */
export function useLocalPreviewReady(
  config: VoiceRuntimeConfig,
  enabled: boolean,
): boolean | undefined {
  const key = enabled ? JSON.stringify(config) : "";
  const [checked, setChecked] = useState<{ key: string; ready: boolean }>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Read the Host's installed recognizer for these settings.
  useEffect(() => {
    if (!key) return;
    let active = true;
    const done = (ready: boolean) => {
      if (active) setChecked({ key, ready });
    };
    // Waits for the last change while the owner edits a path.
    const timer = setTimeout(() => {
      withTimeout(
        localVoiceBackend.inspect(JSON.parse(key) as VoiceRuntimeConfig),
        20_000,
        "Local recognition check",
      ).then(
        (status) => done(status.ready),
        () => done(false),
      );
    }, 500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key]);
  return checked?.key === key ? checked.ready : undefined;
}
