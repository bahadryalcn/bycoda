import {
  createRealtimeSecret,
  createVoiceClientSecret,
  realtimeCredential,
  RealtimeSignInExpiredError,
  type RealtimeProvider,
} from "../voice/voice";
import { DictationCleanupRuns } from "../voice/voice-dictation-runs";
import { processVoiceTranscript } from "../voice/voice-dictation-process";
import { inspectVoiceRuntime } from "../voice/voice-runtime";
import { cloudDictationCredential, transcribeCloudDictation } from "../voice/voice-cloud-dictation";
import { openRouterTranscriptionModels } from "../voice/voice-transcription-catalog";
import { voiceSocketOperations } from "../voice/voice-ws-operations";
import {
  VoiceCallSettingsSchema,
  VOICE_RPC_SCHEMAS,
} from "../../src/shared/model/host-contracts/voice";
import type { ServerBindings } from "./bindings";
import type { OwnerRpcRequest } from "./owner-rpc-context";
const dictationCleanupRuns = new DictationCleanupRuns();
export async function handleVoiceRpc(
  dependencies: Pick<
    ServerBindings,
    "engine" | "voiceCloud" | "localVoice" | "voiceSetup" | "voiceCallSettings" | "voiceRelays"
  >,
  request: OwnerRpcRequest,
): Promise<void> {
  const voiceModels = dependencies.voiceSetup.models;
  switch (request.input.method) {
    case "voice.call.desktopDefault":
      if (!request.thisComputer || request.request.headers.origin)
        throw new Error("Only the local desktop can supply the voice call default.");
      await dependencies.voiceCallSettings.syncDesktopMode(
        VoiceCallSettingsSchema.shape.mode.parse(request.params.mode),
      );
      request.result = { ok: true };
      break;
    case "voice.call.preferences.get":
    case "voice.call.preferences.set": {
      if (request.request.headers.origin || !(await request.domainContext.authorized()))
        throw new Error("Voice preferences require a paired owner device.");
      if (request.input.method === "voice.call.preferences.get") {
        request.result = await dependencies.voiceCallSettings.preferences();
      } else {
        const reset =
          request.params.followDesktop === true && Object.keys(request.params).length === 1;
        await dependencies.voiceCallSettings.save(
          reset ? {} : VOICE_RPC_SCHEMAS["voice.call.settings.set"].params.parse(request.params),
          reset,
        );
        request.result = { ok: true };
      }
      break;
    }
    case "voice.clientSecret":
      await dependencies.engine.store.project(String(request.params.projectId ?? ""));
      request.result = await createVoiceClientSecret();
      break;

    case "voice.local.inspect":
      request.result = await inspectVoiceRuntime(request.params.config, {
        cloudKey: async (provider) => Boolean(await dependencies.voiceCloud.get(provider)),
      });
      break;

    case "voice.realtime.secret":

    case "voice.cloud.status":

    case "voice.cloud.setKey":

    case "voice.dictation.cancel":
    case "voice.dictation.process":
    case "voice.cloud.transcribe":
    case "voice.cloud.models":
      // Sign-ins and keys stay on this computer. Paired owner devices can use
      // transcription, status, the public transcription-model catalog and the opt-in
      // dictation cleanup (a Codex text turn on this computer; runs are scoped to the
      // device's own token, so it can cancel only its own).
      if (
        request.request.headers.origin ||
        !(
          request.thisComputer ||
          ((request.input.method === "voice.cloud.transcribe" ||
            request.input.method === "voice.cloud.status" ||
            request.input.method === "voice.cloud.models" ||
            request.input.method === "voice.dictation.process" ||
            request.input.method === "voice.dictation.cancel") &&
            (await request.domainContext.authorized()))
        )
      )
        throw new Error("Cloud voice is available only on this computer.");
      if (request.input.method === "voice.cloud.models") {
        request.result = await openRouterTranscriptionModels();
        break;
      }
      if (request.input.method === "voice.dictation.cancel") {
        dictationCleanupRuns.cancel(request.tokenHash, request.params.runId);
        request.result = { cancelled: true };
        break;
      }
      if (request.input.method === "voice.dictation.process") {
        request.result = await dictationCleanupRuns.process(
          request.tokenHash,
          request.params.runId,
          request.params,
          (input, signal) => processVoiceTranscript(input, undefined, signal),
        );
        break;
      }
      if (request.input.method === "voice.cloud.transcribe") {
        request.result = await transcribeCloudDictation(
          request.params.provider,
          request.params.audio,
          request.params.language,
          {
            credential: cloudDictationCredential(() => dependencies.voiceCloud.get("openrouter")),
          },
          request.params.model,
        );
        break;
      }
      request.result =
        request.input.method === "voice.realtime.secret"
          ? await createRealtimeSecret(request.params.provider)
          : request.input.method === "voice.cloud.status"
            ? await transcriptionStatus(dependencies.voiceCloud)
            : await dependencies.voiceCloud.setKey(
                request.params.provider,
                request.params.key ?? null,
              );
      break;

    case "voice.local.setup":

    case "voice.local.setupStatus":
      if (!request.thisComputer)
        throw new Error("Voice installation is available only on this computer.");
      if (request.input.method === "voice.local.setup") {
        if (voiceModels.status().state === "working")
          throw new Error("A voice model action is running.");
        if (dependencies.localVoice.isActive)
          throw new Error("Disconnect voice before installing.");
        // Unload a recognizer kept warm after dictation before replacing it.
        dependencies.localVoice.forgetRuntime();
        dependencies.localVoice.close();
      }
      request.result =
        request.input.method === "voice.local.setup"
          ? dependencies.voiceSetup.start(request.params.config)
          : dependencies.voiceSetup.status();
      break;

    case "voice.local.models":
    case "voice.local.modelAction":
    case "voice.local.modelStatus":
    case "voice.local.modelCancel":
      // The paired owner phone manages the same models from Settings → Voice.
      if (
        request.request.headers.origin ||
        !(request.thisComputer || (await request.domainContext.authorized()))
      )
        throw new Error("Voice model management is available only on this computer.");
      if (request.input.method === "voice.local.models") request.result = await voiceModels.list();
      else if (request.input.method === "voice.local.modelStatus")
        request.result = voiceModels.status();
      else if (request.input.method === "voice.local.modelCancel")
        request.result = voiceModels.cancel();
      else {
        if (dependencies.voiceSetup.status().state === "installing")
          throw new Error("Voice setup is still running.");
        if (dependencies.localVoice.isActive)
          throw new Error("Disconnect voice before managing models.");
        dependencies.localVoice.forgetRuntime();
        dependencies.localVoice.close();
        request.result = voiceModels.start(
          request.params.action,
          request.params.id,
          false,
          request.params.config,
        );
      }
      break;

    case "voice.local.speak":
      request.result = dependencies.localVoice.speak(
        request.params.lease,
        request.params.text,
        request.params.language,
      );
      break;

    case "voice.local.speechNext":
      request.result = await dependencies.localVoice.nextSpeech(
        request.params.lease,
        request.params.id,
      );
      break;

    case "voice.local.speechCancel":
      request.result = dependencies.localVoice.cancelSpeech(
        request.params.lease,
        request.params.id,
      );
      break;

    case "voice.local.start":
      if (voiceModels.status().state === "working")
        throw new Error("A voice model action is running.");
      if (dependencies.voiceSetup.status().state === "installing")
        throw new Error("Voice setup is still running.");
      request.result = await dependencies.localVoice.start(
        request.params.config,
        request.params.recognitionOnly === true,
      );
      break;

    case "voice.local.transcribe":
      request.result = await dependencies.localVoice.transcribe(
        request.params.lease,
        request.params.audio,
        request.params.language,
        request.params.endpoint,
        request.params.languageLock,
      );
      break;

    case "voice.local.keepAlive":
      request.result = dependencies.localVoice.keepAlive(request.params.lease);
      break;

    case "voice.local.release":
      request.result = dependencies.localVoice.release(request.params.lease);
      break;

    case "voice.realtime.start":
    case "voice.realtime.audio":
    case "voice.realtime.next":
    case "voice.realtime.interrupt":
    case "voice.realtime.text":
    case "voice.realtime.end":
    case "voice.call.settings.get":
    case "voice.call.settings.set": {
      if (request.request?.headers?.origin)
        throw new Error("Voice call is available only on this computer.");
      const operations = voiceSocketOperations(dependencies);
      request.result = await operations[request.input.method](
        request.params,
        request.domainContext,
      );
      break;
    }
  }
}

async function transcriptionStatus(cloud: ServerBindings["voiceCloud"]) {
  const [status, signIns] = await Promise.all([cloud.status(), realtimeSignIns()]);
  return { ...status, ...signIns };
}

export type RealtimeSignInState = "ready" | "missing" | "expired";

/** A Grok Build token that ran out is told apart from no sign-in: the owner fixes them differently. */
async function signInState(provider: RealtimeProvider): Promise<RealtimeSignInState> {
  try {
    return (await realtimeCredential(provider)) ? "ready" : "missing";
  } catch (error) {
    return error instanceof RealtimeSignInExpiredError ? "expired" : "missing";
  }
}

/**
 * Whether this computer has a Grok Build / Codex sign-in (or env key); never the credential.
 * `signIn` says why one is unusable, so a phone can name the exact step on the computer.
 */
export async function realtimeSignIns() {
  const [openai, xai] = await Promise.all([signInState("openai"), signInState("xai")]);
  return { openai: openai === "ready", xai: xai === "ready", signIn: { openai, xai } };
}
