import {
  STUDIO_CAPABILITY,
  type StudioCapabilitiesResponse,
  type StudioJob,
  type StudioSettings,
  type StudioSettingsPatch,
  type StudioStatusResponse,
} from "../../../shared/model/host-contracts/studio";
import { hostToolRequest, hostToolSupports } from "../../connections/public/hostFeatureClient";

const LOCAL_HOST_TARGET = { kind: "local" } as const;
const BROWSER_PROFILES_CAPABILITY = "browser.profiles.v1";

export type StudioBrowserProfile = {
  id: string;
  name: string;
  kind?: "snapshot" | "persistent";
  agents: boolean;
};

export type StudioBrowserProfilesState = {
  agentAccess: boolean;
  browserDownloads?: boolean;
  localSignIn?: boolean;
  defaultProfileId: string | null;
  developmentProfileId?: string | null;
  profiles: StudioBrowserProfile[];
};

export function studioSupported(): Promise<boolean> {
  return hostToolSupports("", LOCAL_HOST_TARGET, STUDIO_CAPABILITY);
}

export function getStudioStatus(): Promise<StudioStatusResponse> {
  return hostToolRequest<StudioStatusResponse>(
    "",
    STUDIO_CAPABILITY,
    "studio.status",
    {},
    LOCAL_HOST_TARGET,
  );
}

export function getStudioCapabilities(): Promise<StudioCapabilitiesResponse> {
  return hostToolRequest<StudioCapabilitiesResponse>(
    "",
    STUDIO_CAPABILITY,
    "studio.capabilities",
    {},
    LOCAL_HOST_TARGET,
  );
}

export function getStudioSettings(): Promise<StudioSettings> {
  return hostToolRequest<StudioSettings>(
    "",
    STUDIO_CAPABILITY,
    "studio.settings.get",
    {},
    LOCAL_HOST_TARGET,
  );
}

export function updateStudioSettings(patch: StudioSettingsPatch): Promise<StudioSettings> {
  return hostToolRequest<StudioSettings>(
    "",
    STUDIO_CAPABILITY,
    "studio.settings.update",
    patch as Record<string, unknown>,
    LOCAL_HOST_TARGET,
  );
}

export async function listStudioJobs(): Promise<StudioJob[]> {
  const result = await hostToolRequest<StudioJob[] | { jobs: StudioJob[] }>(
    "",
    STUDIO_CAPABILITY,
    "studio.jobs.list",
    {},
    LOCAL_HOST_TARGET,
  );
  return Array.isArray(result) ? result : result.jobs;
}

export function cancelStudioJob(id: string): Promise<StudioJob | null> {
  return hostToolRequest<StudioJob | null>(
    "",
    STUDIO_CAPABILITY,
    "studio.jobs.cancel",
    { id },
    LOCAL_HOST_TARGET,
  );
}

export function listStudioBrowserProfiles(): Promise<StudioBrowserProfilesState> {
  return hostToolRequest<StudioBrowserProfilesState>(
    "",
    BROWSER_PROFILES_CAPABILITY,
    "browser.profiles.list",
    {},
    LOCAL_HOST_TARGET,
  );
}

export function startPersistentGoogleSignIn(
  name: string,
  url?: string,
): Promise<{ signInId: string }> {
  return hostToolRequest<{ signInId: string }>(
    "",
    BROWSER_PROFILES_CAPABILITY,
    "browser.profiles.update",
    {
      action: "startPersistentSignIn",
      value: url ? { name, url } : { name },
    },
    LOCAL_HOST_TARGET,
  );
}

export function finishPersistentGoogleSignIn(id: string): Promise<StudioBrowserProfilesState> {
  return hostToolRequest<StudioBrowserProfilesState>(
    "",
    BROWSER_PROFILES_CAPABILITY,
    "browser.profiles.update",
    {
      action: "finishPersistentSignIn",
      value: id,
    },
    LOCAL_HOST_TARGET,
  );
}

export function cancelPersistentGoogleSignIn(id: string): Promise<null> {
  return hostToolRequest<null>(
    "",
    BROWSER_PROFILES_CAPABILITY,
    "browser.profiles.update",
    {
      action: "cancelPersistentSignIn",
      value: id,
    },
    LOCAL_HOST_TARGET,
  );
}
