import { useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { isRemoteProjectPath } from "../../../../shared/lib/paths";
import { isLocalSyncMachine } from "../../../connections/public/localSync";
import {
  parseRemotePath,
  rememberRemoteProject,
  remotePath,
} from "../../../connections/public/remoteProjects";
import type { HostProject, RemoteMachine } from "../../../connections/public/protocol";
import {
  getComposerAttachments,
  getComposerDraft,
  returnToComposer,
  setComposerDraft,
} from "../../../sessions/public/draftCache";
import type {
  PanelSessionPortal,
  PanelSessionScope,
} from "../../../sessions/public/SessionDiscussionPanel";
import { projectIdForCwd } from "./workspaceSelection";

const OPEN_KEY = "bycoda.social.chatOpen";

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean): void {
  try {
    localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    /* The panel remains usable without preference storage. */
  }
}

/** Puts the prompt in the chat's message field. False when the field already holds something. */
function offerPrompt(sessionId: string, prompt: string): boolean {
  if (getComposerDraft(sessionId) === prompt || returnToComposer(sessionId, prompt)) return true;
  if (getComposerDraft(sessionId) || getComposerAttachments(sessionId).length) return false;
  // The message field is not on screen yet; it starts with this draft.
  setComposerDraft(sessionId, prompt);
  return true;
}

export type SocialChatInput = {
  machine?: RemoteMachine;
  projects: HostProject[];
  /** The project filter; undefined means all projects. */
  projectId?: string;
  /** The folder that opened Social. */
  cwd: string;
  onOpenSession?: (scope: PanelSessionScope) => Promise<string>;
  onSessionMount?: (portal: PanelSessionPortal | null) => void;
};

/**
 * The Social AI chat: which project folder it runs in, whether it is open, and the prompt another
 * screen hands to it. A conversation needs a folder. With all projects shown it uses the folder
 * Social was opened from; when that is no project of this Host, the owner picks one for the chat
 * and the lists stay unfiltered. A prompt is never sent and never replaces text already written.
 */
export function useSocialChat({
  machine,
  projects,
  projectId,
  cwd,
  onOpenSession,
  onSessionMount,
}: SocialChatInput) {
  const [open, setOpen] = useState(readOpen);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState<{ prompt?: string }>();
  const [refused, setRefused] = useState<string>();
  const mounted = useRef<string | undefined>(undefined);
  const waiting = useRef<string | undefined>(undefined);

  const local = !!machine && isLocalSyncMachine(machine);
  const remote = parseRemotePath(cwd);
  const folderProjectId =
    machine && remote && remote.environmentId === machine.environmentId
      ? projectIdForCwd(projects, remote.hostPath)
      : undefined;
  const effectiveId =
    projectId ?? (machine ? chosen[machine.id] : undefined) ?? folderProjectId ?? undefined;
  const project = projects.find((item) => item.id === effectiveId);
  const localFolder = local && cwd && cwd !== "~" && !isRemoteProjectPath(cwd) ? cwd : "";
  const folderOf = (item: HostProject | undefined) =>
    !machine
      ? ""
      : !item
        ? localFolder
        : !local
          ? remotePath(machine.environmentId, item.cwd)
          : isRemoteProjectPath(item.cwd)
            ? ""
            : item.cwd;
  const sessionCwd = folderOf(project);
  const needsProject = !!machine && !sessionCwd;
  const available =
    !!onOpenSession && !!onSessionMount && !!machine && (!needsProject || projects.length > 0);
  const scope: PanelSessionScope = {
    key: JSON.stringify(["social", machine?.id ?? "", project?.id ?? null, sessionCwd]),
    cwd: sessionCwd,
    title: t("Social Media"),
  };

  const change = (next: boolean) => {
    setOpen(next);
    writeOpen(next);
    if (!next) setRefused(undefined);
  };
  const show = (prompt?: string) => {
    setRefused(undefined);
    if (prompt) {
      if (mounted.current && !offerPrompt(mounted.current, prompt)) setRefused(prompt);
      else if (!mounted.current) waiting.current = prompt;
    }
    change(true);
  };
  return {
    /** The panel is on screen. */
    open: open && available && !needsProject,
    available,
    scope,
    projectId: project?.id,
    /** The project choice is open; the caller renders the list and calls `pickProject`. */
    picking: !!picking,
    /** A prompt that was not added because the message field already held text. */
    refused,
    dismissRefused: () => setRefused(undefined),
    /** Opens the chat, with a prompt ready when one is given. */
    openChat: (prompt?: string) => {
      if (!available) return;
      if (needsProject) setPicking({ prompt });
      else show(prompt);
    },
    pickProject: (id: string) => {
      if (!machine) return;
      setChosen({ ...chosen, [machine.id]: id });
      const prompt = picking?.prompt;
      setPicking(undefined);
      show(prompt);
    },
    cancelPicking: () => setPicking(undefined),
    close: () => change(false),
    onOpen: async () => {
      if (machine && project && !local) rememberRemoteProject(machine.environmentId, project);
      const sessionId = await onOpenSession!(scope);
      const prompt = waiting.current;
      waiting.current = undefined;
      if (prompt && !offerPrompt(sessionId, prompt)) setRefused(prompt);
      return sessionId;
    },
    onMount: (portal: PanelSessionPortal | null) => {
      mounted.current = portal?.sessionId;
      onSessionMount?.(portal);
    },
  };
}
