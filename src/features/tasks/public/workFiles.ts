import { t } from "../../../shared/i18n";
import { WORK_ATTACHMENTS_CAPABILITY } from "../../../shared/model/host-contracts/work-draft";
import { machineCapabilities } from "../../automations/public/hostMachines";
import type { RemoteAttachment, RemoteMachine } from "../../connections/public/protocol";
import { uploadRemoteAttachments } from "../../connections/public/remoteAttachments";
import { remoteRequest } from "../../connections/public/connections";
import {
  isHostAuthorizationRefusal,
  isLocalRefusal,
  isUnsupportedRemoteRoute,
} from "../../connections/public/remoteFailure";
import {
  ATTACHMENT_OWNERSHIP_CAPABILITY,
  attachmentOwnerId,
  attachmentOwnershipScope,
} from "../../connections/public/remoteAttachments";
import type { Attachment } from "../../sessions/public/attachments";

/** Local bytes stay in the draft until the save target is known. A reference that came from
 * the saved record is retained as-is, never interpreted as a path on the viewing computer. */
export async function withWorkFiles<T>(
  machine: RemoteMachine,
  files: readonly Attachment[] | undefined,
  save: () => Promise<T>,
  saved: readonly RemoteAttachment[] = [],
  capabilities?: readonly string[],
) {
  if (!files?.length) return save();
  const supported = capabilities ?? (await machineCapabilities(machine));
  if (!supported.includes(WORK_ATTACHMENTS_CAPABILITY))
    throw new Error(t("Update this project's Host to create work from here."));
  const pending = [...new Map(files.map((file) => [file.id, file])).values()].filter((file) => {
    if (file.hostEnvironmentId && file.hostEnvironmentId !== machine.environmentId)
      throw new Error(t("The file could not be attached."));
    return !saved.some((ref) => ref.id === file.id);
  });
  if (!pending.length) return save();
  const { id, environmentId } = machine;
  const ownership = supported.includes(ATTACHMENT_OWNERSHIP_CAPABILITY)
    ? attachmentOwnershipScope(
        id,
        environmentId,
        attachmentOwnerId("desktop-work", id),
        (method, params) => remoteRequest(id, method, params, false, false, environmentId),
      )
    : undefined;
  const source =
    "work:" +
    pending
      .map((file) => file.id)
      .sort()
      .join(",");
  const alreadyHeld = ownership && (await ownership.sourceNames()).includes(source);
  let sent = false;
  let release = false;
  try {
    for (let index = 0; index < pending.length; index += 20) {
      await uploadRemoteAttachments(id, pending.slice(index, index + 20), {
        environmentId,
        ownership,
        ownershipSource: source,
      });
    }
    sent = true;
    const result = await save();
    release = true;
    return result;
  } catch (error) {
    // Never revoke an earlier in-doubt attempt just because its retry failed to upload.
    release =
      !alreadyHeld &&
      (!sent ||
        isHostAuthorizationRefusal(error) ||
        isLocalRefusal(error) ||
        isUnsupportedRemoteRoute(error));
    throw error;
  } finally {
    ownership?.finishJob(source);
    // A lost acknowledgement keeps the claim for a retry. Cleanup failure cannot undo a saved job.
    if (release)
      await ownership
        ?.replaceDurable(source, [])
        .catch((error: unknown) => console.warn("Work attachment release deferred", error));
  }
}
