import type { StreamPlan } from "./replay";

/** What the fixture page builds. The runner passes it as `?cfg=<json>`; the page reads nothing else. */
export type FixtureConfig = {
  seed: number;
  /** Panes mounted, as sessions 0..openSessions-1. Hidden panes stay mounted like the app's tabs. */
  openSessions: number;
  /** Sessions shown at the start. */
  visible: number[];
  layout: "single" | "grid";
  transcriptBlocks: number;
  /** Sessions the Host lists (sidebar rows); at least openSessions. */
  sidebarRows: number;
  /** Runs the Last-sessions catalog poller (src/features/sessions/data/sessionCatalog.ts) like the app does when that page is open. */
  catalog: boolean;
  /** `on`: chat background image, blur and glass layers; `off`: none of them; `bg-only`: image without backdrop-filter. */
  effects: "on" | "off" | "bg-only";
  /** Mounts the real search page (LiveSearchView) over the main area, as WorkspaceAuxSurfaces does. */
  search?: boolean;
  stream?: StreamPlan;
};

export const HARNESS_VERSION = "h2-1";

export function encodeConfig(config: FixtureConfig): string {
  return encodeURIComponent(JSON.stringify(config));
}
