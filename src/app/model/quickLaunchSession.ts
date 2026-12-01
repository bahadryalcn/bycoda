import type { AgentTextMark } from "../../features/connections/model/agentText";
import { chooseDraftTarget, draftTarget } from "../../features/connections/model/draftTarget";
import { rememberProject, type RecentProject } from "../../features/projects/model/recents";
import type { QuickLaunch } from "../../features/quick-composer/model/quickComposer";
import { decidedHelpers } from "../../shared/model/helperSettings";
import { applyQuickWorkspace } from "../../features/quick-composer/model/quickWorkspace";
import { prepareAttachments } from "../../features/sessions/model/attachments";
import { mergeModelSettings, resolveModel } from "../../features/sessions/model/models";
import { newSession, type Session, type Attachment } from "../../features/sessions/model/session";
import { newTab, type SplitDir, type WorkspaceTab } from "../../features/workspace/model/layout";
import type { SubmissionAcceptance } from "./submissionAcceptance";

/** Complete the workspace handoff before the receiver acknowledges the launch. */
export async function acceptQuickLaunch(
  launch: QuickLaunch,
  deliveryId: string,
  workspace: {
    getSessions: () => Session[];
    /** The Host's copy of the chat this launch already started; throws when it cannot say. */
    startedChat?: (sessionId: string) => Promise<Session | undefined>;
    updateSessions: (update: (sessions: Session[]) => Session[]) => void;
    appendTab: (tab: WorkspaceTab, cwd: string) => void;
    placeSession?: (
      sessionId: string,
      placement: { direction: SplitDir; besideSessionId: string },
      cwd: string,
    ) => string;
    setProjectCwd: (cwd: string) => void;
    setRecents: (recents: RecentProject[]) => void;
    revealTab: (id: string, cwd: string) => void;
    submit: (
      sessionId: string,
      text: string,
      attachments: Attachment[],
      options?: { intent?: "plan" | "orchestrate" } & AgentTextMark,
    ) => SubmissionAcceptance;
    saveDraft?: (
      sessionId: string,
      text: string,
      attachments: Attachment[],
      ...mark: [AgentTextMark?]
    ) => SubmissionAcceptance;
  },
  placement?: { direction: SplitDir; besideSessionId: string },
  // Not part of the launch, because an agent's request fills that.
  ...mark: [AgentTextMark?]
): Promise<void> {
  // Rehydrate image previews in this webview; the floating panel sends paths.
  const attachments = await prepareAttachments(launch.attachments ?? []);
  const existing = workspace.getSessions().find((session) => session.id === deliveryId);
  if (
    existing?.quickLaunchAccepted ||
    existing?.blocks.some((block) => block.role === "user" && !block.draft)
  )
    return;
  // The launch is the chat's id. After a restart only the Host knows it was delivered, and a
  // second send would be a follow-up in that chat.
  const started = (await workspace.startedChat?.(deliveryId)) ?? existing;
  const first = started?.blocks.find((block) => block.role === "user");
  if (first) {
    if (first.draft && (!launch.draft || first.text !== launch.prompt))
      throw new Error("Request ID was already used for another session launch");
    return;
  }
  if (started && started !== existing) return;
  const session =
    existing ??
    applyQuickWorkspace(
      newSession(launch.harness, launch.cwd, launch.model, launch.runtimeMode),
      launch,
    );
  session.id = deliveryId;
  if (launch.modelSettings) {
    session.modelSettings = mergeModelSettings(
      resolveModel(session.harness, session.model),
      launch.modelSettings,
    );
  }
  if (!existing) {
    const tab = newTab(session.id);
    // Resolve the target before adding the session, so a closed pane cannot
    // leave behind an orphaned launch if placement fails.
    const tabId = placement ? workspace.placeSession?.(session.id, placement, launch.cwd) : tab.id;
    if (!tabId) throw new Error("The target pane is unavailable");
    // The launch chose what it runs, so a machine's defaults only give it an account and the
    // helpers it does not name. A target that is already saved comes from the caller, or from the
    // owner after an earlier delivery.
    if (!draftTarget(session.id))
      chooseDraftTarget(
        session,
        launch.model ? "model" : "provider",
        undefined,
        true,
        decidedHelpers({}, launch.modelSettings ?? {}),
      );
    workspace.updateSessions((sessions) => [...sessions, session]);
    if (!placement) workspace.appendTab(tab, launch.cwd);
    if (launch.reveal) {
      // The title bar filters tabs by this project. Select it before the tab.
      workspace.setProjectCwd(launch.cwd);
      workspace.setRecents(await rememberProject(launch.cwd));
      workspace.revealTab(tabId, launch.cwd);
    }
  }
  if (launch.draft) {
    if (
      !workspace.saveDraft ||
      !(await workspace.saveDraft(session.id, launch.prompt, attachments, ...mark))
    ) {
      throw new Error("The workspace could not save the session draft yet.");
    }
  } else if (
    !(await workspace.submit(session.id, launch.prompt, attachments, {
      ...(launch.intent ? { intent: launch.intent } : {}),
      ...mark[0],
    }))
  ) {
    throw new Error("The workspace could not accept the queued session yet.");
  }
  workspace.updateSessions((sessions) =>
    sessions.map((item) =>
      item.id === deliveryId ? { ...item, quickLaunchAccepted: true } : item,
    ),
  );
}
