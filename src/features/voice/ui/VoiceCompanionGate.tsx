import { lazy, Suspense, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { IS_WIN } from "../../../platform/tauri/platform";
import { Button } from "../../../shared/ui/Button";
import { Mic } from "../../../shared/ui/icons";
import { t } from "../../../shared/i18n";
import { assistantRequest, useAssistantSnapshot } from "../../assistant/model/assistantClient";
import { migrateVoiceOwnerMemory } from "../model/voiceHostMemory";
import { AssistantSetup } from "../../assistant/ui/AssistantSetup";
import { useVoiceSettings } from "../model/voiceSettings";
import { syncDesktopCallDefault } from "../model/desktopCallDefault";
import { useVoiceWake } from "./useVoiceWake";
import type { VoiceCompanionProps } from "./VoiceCompanion";
import { VoiceLauncherFrame } from "./companion/VoiceLauncher";
import { useVoiceLauncherSlot } from "./companion/voiceLauncherSlot";

const Companion = lazy(() =>
  import("./VoiceCompanion").then((module) => ({ default: module.VoiceCompanion })),
);

/** Opt-in, per device. Unmounting releases voice while coding turns continue. */
export function VoiceCompanionGate(props: VoiceCompanionProps) {
  const settings = useVoiceSettings();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Synchronize the Windows shortcut and indicator lifetime with dictation, independent of the companion.
  useEffect(() => {
    if (!IS_WIN || !isTauri() || !settings.dictationEnabled) return;
    let disposed = false;
    let release: (() => void) | undefined;
    void import("../model/dictationIslandHost")
      .then(({ mountDictationIsland }) => {
        if (!disposed) release = mountDictationIsland();
      })
      .catch((error: unknown) => console.warn("Could not start dictation controls", error));
    return () => {
      disposed = true;
      release?.();
    };
  }, [settings.dictationEnabled]);
  const { snapshot, error, loading, refresh } = useAssistantSnapshot();
  const hostReady = !!snapshot;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the local Host's phone call default in sync with the desktop provider.
  useEffect(() => {
    if (hostReady && isTauri()) void syncDesktopCallDefault(settings.mode);
  }, [hostReady, settings.mode]);
  const [setup, setSetup] = useState(false);
  const slot = useVoiceLauncherSlot();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Migrate persisted owner memory when assistant setup completes.
  useEffect(() => {
    if (snapshot?.profile.setupComplete)
      void migrateVoiceOwnerMemory(snapshot, assistantRequest).catch(() => {
        /* Retry on the next owner state refresh; legacy data remains intact. */
      });
  }, [snapshot?.profile.setupComplete]);
  if (!settings.enabled) return null;
  if (!snapshot || !snapshot.profile.setupComplete || !snapshot.profile.voiceSetupComplete)
    return (
      <>
        <VoiceLauncherFrame>
          <Button
            iconOnly
            variant={slot ? "ghost" : undefined}
            label={error ? t("Retry") : t("Set up voice")}
            tooltip={error || undefined}
            loading={loading}
            onClick={() => (snapshot ? setSetup(true) : void refresh())}
          >
            <Mic className="icon-lg" />
          </Button>
        </VoiceLauncherFrame>
        {setup && snapshot ? <AssistantSetup voice onClose={() => setSetup(false)} /> : null}
      </>
    );
  return (
    <>
      <ReadyCompanion
        companion={props}
        wakeInput={{
          settings,
          profile: snapshot.profile,
          manualPresence: snapshot.presence?.state,
        }}
      />
      {setup ? <AssistantSetup voice onClose={() => setSetup(false)} /> : null}
    </>
  );
}

function ReadyCompanion({
  companion,
  wakeInput,
}: {
  companion: VoiceCompanionProps;
  wakeInput: Parameters<typeof useVoiceWake>[0];
}) {
  const wake = useVoiceWake(wakeInput);
  return (
    <Suspense fallback={null}>
      {/* Navigation updates future speech targets without remounting the audio owner. */}
      <Companion {...companion} wakeControls={wake} />
    </Suspense>
  );
}
