import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { StudioSettingsSection } from "../../../studio";
import { localHostIdentity, subscribeLocalHost } from "../../../connections/public/localHost";
import type { SocialAccountsTarget, SocialScreenProps } from "../shell/screens";
import { kitErrorText, kitKey } from "../content/useContentKit";
import { ClipForm } from "./ClipForm";
import { ClipJobList } from "./ClipJobList";
import { useClipJobs } from "./useClipJobs";

/**
 * Social Media Studio screen: short clips from long videos, then the Google AI video, image, music,
 * voice, research and FFmpeg workspace.
 */
export function StudioScreen({
  client,
  machineId,
  projectId,
  shellState,
  active,
  onNavigate,
}: SocialScreenProps) {
  const queryClient = useQueryClient();
  const clips = useClipJobs(client, projectId, active);
  const thisComputer = useSyncExternalStore(
    subscribeLocalHost,
    () => localHostIdentity()?.machineId === machineId,
  );
  const addToLibrary = async (jobId: string) => {
    try {
      await client.request("library.addFromStudio", {
        jobId,
        ...(projectId ? { projectId } : {}),
      });
    } catch (error) {
      throw new Error(kitErrorText(error), { cause: error });
    }
    await queryClient.invalidateQueries({ queryKey: kitKey(client, "library.list", projectId) });
  };
  return (
    <div className="flex min-w-0 flex-col gap-(--space-4)">
      <div className="flex w-full max-w-280 min-w-0 flex-col gap-(--space-4)">
        <ClipForm
          client={client}
          projectId={projectId}
          thisComputer={thisComputer}
          aiStopped={shellState.aiStopped}
          onCreated={clips.show}
        />
        <ClipJobList
          client={client}
          clips={clips}
          onOpenLibrary={() =>
            onNavigate("accounts", { publishingSection: "library" } satisfies SocialAccountsTarget)
          }
        />
      </div>
      {/* Studio jobs live on this computer, so another Host has no file to add. */}
      <StudioSettingsSection onAddToLibrary={thisComputer ? addToLibrary : undefined} />
    </div>
  );
}
