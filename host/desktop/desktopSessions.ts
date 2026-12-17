import { normalizeProjectPath, sameProjectPath, warmProjectPaths } from "./project-path";
import { DesktopLive } from "./desktopLive";

/**
 * The desktop window client's live state (heartbeat, project directory, removal leases)
 * and its path comparison rules. The Host owns every session; nothing is read from the
 * desktop database here.
 */
export class DesktopSessions {
  declare private readonly platform: NodeJS.Platform;
  declare readonly live: DesktopLive;

  constructor(live = new DesktopLive(), platform: NodeJS.Platform = process.platform) {
    this.platform = platform;
    this.live = live;
  }

  samePath(a: string, b: string): boolean {
    return sameProjectPath(a, b, this.platform);
  }

  /** The key `samePath` compares: equal keys are the same folder. */
  pathKey(path: string): string {
    return normalizeProjectPath(path, this.platform);
  }

  warmProjectPaths(paths: readonly string[]) {
    return warmProjectPaths(paths, this.platform);
  }

  close(): void {}

  async closeAsync(): Promise<void> {}
}
