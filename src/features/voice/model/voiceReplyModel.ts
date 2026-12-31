import { invoke } from "@tauri-apps/api/core";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { VOICE_ROUTING_CAPABILITY, type VoicePriority } from "../../../shared/model/voiceRouting";
import type { RemoteMachine } from "../../connections/public/protocol";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { remoteRequest } from "../../connections/public/connections";
import { draftTarget } from "../../connections/public/draftTarget";
import { resolveModelRouting } from "../../model-routing/public/choice";
import {
  HOST_MODEL_ROUTING,
  type ModelRoutingTarget,
} from "../../../shared/model/host-contracts/model-routing";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  sessionProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import type { Session } from "../../sessions/public/session";

/**
 * The model that the conversation shows. Before its first message that is the composer's choice;
 * the session itself may still hold a stand-in from before the model list arrived.
 */
function shownModel(session: Session): ModelRoutingTarget {
  const draft = session.blocks.length ? undefined : draftTarget(session.id);
  const { harness, model, modelSettings } = draft
    ? { ...draft, modelSettings: draft.settings }
    : session;
  const providerAccountId =
    draft?.account === null
      ? DEFAULT_PROVIDER_ACCOUNT_ID
      : (draft?.account ?? (harness === session.harness ? session.providerAccountId : undefined));
  return {
    harness,
    model,
    providerAccountId: supportsProviderAccounts(harness)
      ? sessionProviderAccountId(harness, {
          providerAccountId,
          providerSessionId: draft ? undefined : session.providerSessionId,
        })
      : undefined,
    modelSettings: modelSettings ?? {},
  };
}

/** Resolve once per spoken turn. Discovery failure keeps the focused model; quota holds do not. */
export async function voiceReplyModel(
  session: Session,
  priority?: VoicePriority,
): Promise<ModelRoutingTarget> {
  const fallback = shownModel(session);
  let resolution;
  try {
    const machines = await invoke<RemoteMachine[]>("remote_machines");
    const local = machines?.find(isLocalSyncMachine);
    if (!local) return fallback;
    const host = await remoteRequest<{ capabilities?: string[] }>(
      local.id,
      "environment.describe",
      {},
    );
    if (!host.capabilities?.includes(HOST_MODEL_ROUTING)) return fallback;
    resolution = await resolveModelRouting(local.id, {
      role: "voice.reply",
      ...(host.capabilities.includes(VOICE_ROUTING_CAPABILITY)
        ? {
            ...(session.cwd && !isRemoteProjectPath(session.cwd) ? { cwd: session.cwd } : {}),
            ...(priority ? { voicePriority: priority } : {}),
          }
        : {}),
    });
  } catch {
    return fallback;
  }
  if (resolution.ok) return resolution.target;
  if (resolution.reason === "notConfigured") return fallback;
  throw new Error(
    "No eligible model is available for voice replies. Check Settings → Accounts and defaults → Automatic models.",
  );
}
