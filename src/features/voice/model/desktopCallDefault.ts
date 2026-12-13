import { hostToolRequest } from "../../connections/public/hostFeatureClient";
import { VOICE_CALL_DEFAULT_CAPABILITY } from "../../../shared/model/host-contracts/voice";
import type { VoiceMode } from "./voiceSettings";

let pending = Promise.resolve();

/** Keep rapid provider changes in order. Older Hosts keep their own phone settings. */
export function syncDesktopCallDefault(mode: VoiceMode) {
  pending = pending
    .then(async () => {
      await hostToolRequest(
        "",
        VOICE_CALL_DEFAULT_CAPABILITY,
        "voice.call.desktopDefault",
        { mode },
        { kind: "local" },
      );
    })
    .catch(() => {
      // A missing or older local Host cannot mirror the preference. Retry on the next launch or change.
    });
  return pending;
}
