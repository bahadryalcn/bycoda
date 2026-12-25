import type { ClipSpeech } from "../../../src/features/social/model/publishingKit";
import type { StudioJob } from "../../../src/shared/model/host-contracts/studio";
import type { HostStore } from "../../store";
import type { SocialServiceApi } from "../core/social-service-api";
import type { SocialAudienceStore } from "../store/social-audience-store";
import type { ClipTranscriber } from "./clip-audio";
import type { ClipCommandRunner } from "./clip-process";
import { ClipService } from "./clip-service";

/** What clips need from the Host beside the Social service. Tests supply fakes. */
export type ClipRuntime = {
  store: HostStore;
  /** The Social folder; uploads live in its `media` folder. */
  directory: string;
  findFfmpeg: () => Promise<string | undefined>;
  findFfprobe: (ffmpeg: string) => Promise<string | undefined>;
  /** Opens the owner's own engine. A cloud engine is used only when `speech` names it. */
  openSpeech: (speech: ClipSpeech, language: string | undefined) => ClipTranscriber;
  studio?: {
    job: (id: string) => Promise<StudioJob | undefined>;
    /** The folder a job's output paths are relative to. */
    root: (job: StudioJob) => Promise<string>;
  };
  /** Replaced by tests. */
  run?: ClipCommandRunner;
};

type SocialHost = SocialServiceApi & { audience: SocialAudienceStore };
type Attached = { runtime: ClipRuntime; clips: ClipService };
const attached = new WeakMap<SocialServiceApi, Attached>();

/** Connects clips to one Social service. The Host composition calls it once, after Social is ready. */
export function attachClips(service: SocialHost, runtime: ClipRuntime): ClipService {
  const clips = new ClipService(runtime, service, service.audience);
  attached.set(service, { runtime, clips });
  return clips;
}

export function clipHost(service: SocialServiceApi): Attached {
  const found = attached.get(service);
  if (!found) throw new Error("Video tools are unavailable on this Host.");
  return found;
}

/** Ends the running job and its processes. The next start reports the job as interrupted. */
export async function closeClips(service: SocialServiceApi): Promise<void> {
  await attached.get(service)?.clips.close();
}
