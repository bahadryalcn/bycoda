import { useEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { localVoiceBackend } from "./localVoiceClient";
import type { VoiceMode } from "./voiceSettings";

/** The one provider list, in one order, for the settings page and the setup step. */
export function useVoiceProviders(mode: VoiceMode, enabled: boolean) {
  const [status, setStatus] = useState<{ xai?: boolean; openai?: boolean }>();
  const request = useRef(0);
  async function refresh() {
    const id = ++request.current;
    const next = await localVoiceBackend.cloudStatus().catch(() => ({}));
    if (id === request.current) setStatus(next);
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refresh Host sign-ins on mount and when returning from an external login.
  useEffect(
    function syncVoiceSignIns() {
      if (!enabled) return;
      void refresh();
      window.addEventListener("focus", refresh);
      return () => {
        window.removeEventListener("focus", refresh);
      };
    },
    [enabled],
  );

  const options: { value: VoiceMode; label: string }[] = [{ value: "local", label: t("Local") }];
  if (status?.xai) options.push({ value: "grok", label: "Grok Voice" });
  if (status?.openai) options.push({ value: "openai", label: "OpenAI Realtime" });
  const selected = options.find((option) => option.value === mode);
  return {
    selected,
    select: {
      options,
      value: selected?.value ?? "",
      placeholder: status ? t("Unavailable") : t("Checking…"),
      onOpen: refresh,
    },
  };
}
