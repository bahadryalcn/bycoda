import { AssistantConnections } from "./assistant-connections";
import { join } from "node:path";
import { OsSocialCredentials } from "../social/social-credentials";
import { VoiceCloudCredentials } from "../voice/voice-cloud-credentials";
import { LocalVoiceService } from "../voice/voice-local";
import { VoiceSetupService } from "../voice/voice-setup";
import { VoiceCallSettingsStore } from "../voice/voice-call-settings";
import { inspectVoiceRuntime } from "../voice/voice-runtime";
import { VoiceRealtimeRelays } from "../voice/voice-realtime-relay";
import { VoiceWindows } from "../voice/voice-window";
import { createRealtimeSecret } from "../voice/voice";
import { assistantDomain } from "../domains/assistant/service";
import { recordDuration } from "../diagnostics/perf-metrics";
import { realtimeSignIns } from "./rpc-voice";
import type { ServerBindings } from "./bindings";
export function createVoiceRuntime(
  dependencies: Pick<
    ServerBindings,
    "featureDirectory" | "engine" | "assistant" | "projectsService" | "desktop"
  >,
) {
  // Cloud voice keys (ElevenLabs) live in their own OS-encrypted vault.
  const voiceCloud = new VoiceCloudCredentials(
    new OsSocialCredentials(
      join(dependencies.featureDirectory, "voice", "credentials"),
      dependencies.engine.store.environmentId,
    ),
  );
  const localVoice = new LocalVoiceService({ cloudKey: (provider) => voiceCloud.get(provider) });
  const voiceSetup = new VoiceSetupService();
  const voiceCallSettings = new VoiceCallSettingsStore(
    join(dependencies.featureDirectory, "voice", "call-settings.json"),
    async () => {
      const { openai, xai } = await realtimeSignIns();
      return { grok: xai, openai };
    },
    async () => (await inspectVoiceRuntime({ natural: true }, { readinessOnly: true })).ready,
  );
  // The phone call's Grok Voice / OpenAI Realtime runs here; the phone is microphone and speaker.
  // Assistant and projects are composed later, so they are read when a call needs them.
  const voiceRelays = new VoiceRealtimeRelays({
    secret: (provider) => createRealtimeSecret(provider),
    settings: () => voiceCallSettings.read(),
    threadBinding: (id) => dependencies.assistant.threadBinding(id),
    assistantRequest: (raw, context) =>
      assistantDomain(dependencies.assistant, dependencies.engine.store)(raw, context),
    projectDirectory: (context) => dependencies.projectsService.directory({}, context),
    nothingHidden: async ({ principalId }) => {
      const { live } = dependencies.desktop;
      return live.nothingConcealed(live.groupLock.access(principalId));
    },
    pauseDetector: {
      start: async (yields) => {
        if (
          voiceSetup.status().state === "installing" ||
          voiceSetup.models.status().state === "working"
        )
          throw new Error("Voice setup is still running.");
        return localVoice.start({ natural: false }, true, { joinLoaded: true, yields });
      },
      detect: (lease, audio) => localVoice.transcribe(lease, audio, undefined, "detect"),
      keepAlive: (lease) => localVoice.keepAlive(lease),
      release: (lease) => localVoice.release(lease),
    },
    onVoiceWork: (listener) => dependencies.assistant.onVoiceWork(listener),
    timing: (stage, milliseconds) => recordDuration(`voice.stage.${stage}`, milliseconds),
  });
  const connections = new AssistantConnections(
    dependencies.featureDirectory,
    dependencies.engine.store.environmentId,
    new VoiceWindows((listener) => dependencies.assistant.onVoiceWork(listener)),
  );
  return { connections, voiceCloud, localVoice, voiceSetup, voiceCallSettings, voiceRelays };
}
