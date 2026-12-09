import type {
  PullRequestRef,
  ReviewGuide,
  ReviewGuideSettings,
} from "../../../src/shared/model/host-contracts/pull-requests";
import type { PullRequestStorage } from "../pull-request-storage";

const GLOBAL = "global";
/** Guides are off until the owner turns them on: each one runs a model in a checkout. */
export const DEFAULT_GUIDE_SETTINGS: ReviewGuideSettings = { enabled: false };

export type GuideSettingsView = {
  global: ReviewGuideSettings;
  /** This project's own settings; null when it follows the global ones. */
  project: ReviewGuideSettings | null;
};

type Storage = Pick<
  PullRequestStorage,
  "guide" | "putGuide" | "settings" | "putSettings" | "deleteSettings"
>;

/**
 * One saved guide per pull request (the newest run wins) and the guide settings, global and
 * per project. A guide written for another head than the current one is stale, not removed:
 * the reviewer can still read it while a new one is written.
 */
export class ReviewGuideStore {
  constructor(private readonly storage: Storage) {}

  async read(
    ref: PullRequestRef,
    currentHeadSha: string,
  ): Promise<{ guide: ReviewGuide | null; stale: boolean }> {
    const guide = (await this.storage.guide(ref)) ?? null;
    return {
      guide,
      stale: !!guide && guide.headSha.toLowerCase() !== currentHeadSha.toLowerCase(),
    };
  }

  async write(ref: PullRequestRef, guide: ReviewGuide): Promise<void> {
    await this.storage.putGuide(ref, guide);
  }

  async settings(projectId: string): Promise<GuideSettingsView> {
    const [global, project] = await Promise.all([
      this.storage.settings(GLOBAL),
      this.storage.settings(projectId),
    ]);
    return { global: global ?? DEFAULT_GUIDE_SETTINGS, project: project ?? null };
  }

  /** The project's own settings when it has them, else the global ones. */
  async effective(projectId: string): Promise<ReviewGuideSettings> {
    const view = await this.settings(projectId);
    return view.project ?? view.global;
  }

  /** Null resets the scope: the global settings to their defaults, a project to the global ones. */
  async setSettings(
    projectId: string,
    scope: "global" | "project",
    settings: ReviewGuideSettings | null,
  ): Promise<GuideSettingsView> {
    if (scope === "project" && projectId === GLOBAL)
      throw new Error("This project's id is reserved for the global settings.");
    const key = scope === "global" ? GLOBAL : projectId;
    if (settings) await this.storage.putSettings(key, settings);
    else await this.storage.deleteSettings(key);
    return await this.settings(projectId);
  }
}
