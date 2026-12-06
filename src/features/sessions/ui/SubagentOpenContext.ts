import { createContext } from "react";
import type { HarnessId } from "../model/session";

export type SubagentTabTarget = {
  parentSessionId: string;
  childSessionId?: string;
  blockId?: string;
  title: string;
  harness?: HarnessId;
};

export type OpenSubagentTabRequest = SubagentTabTarget & {
  cwd: string;
  projectCwd?: string;
  /** Override the saved Subagent view preference (e.g. "Open as tab" from a sheet). */
  placement?: "pane" | "workspace";
  /** Open a second tab instead of replacing an existing subagent tab for the same session. */
  newTab?: boolean;
};

export type SubagentOpenActions = {
  openTab: (request: OpenSubagentTabRequest) => void;
  switchTab: (fileId: string, next: SubagentTabTarget) => void;
};

/** Opens or switches a session's subagent tab beside chat or in the top bar. */
export const SubagentOpenContext = createContext<SubagentOpenActions | null>(null);
