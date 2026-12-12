import { useRef } from "react";
import { sameProjectPath } from "../../../features/projects/model/recents";
import {
  resolveVoiceProjects,
  voiceNameKey,
} from "../../../features/voice/model/voiceProjectNames";
import {
  VOICE_REJECTED_NEXT,
  VoiceActionRefusal,
  voiceWorkspaceTools,
  type VoiceWorkspaceActionsDeps,
  type VoiceWorkspaceResult,
  type VoiceWorkspaceSession,
} from "../../../features/voice/model/voiceWorkspaceActions";

import { APP_UI_SETTINGS, APP_UI_VIEWS } from "../../model/appUiControl";
import { AppRequestUnknownError } from "../control/appRequest";
import { createVoiceInspect } from "../../../features/voice/model/voiceWorkspaceInspect";

/** Files and terminal are panels, not destinations; every other view comes from the registry. */
const voiceInspect = createVoiceInspect({
  views: APP_UI_VIEWS.filter((view) => view !== "files" && view !== "terminal"),
  sections: APP_UI_SETTINGS,
});
const allTools = [...voiceWorkspaceTools, ...voiceInspect.tools];

const clean = (value: unknown, field: string, max = 4096) => {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error(`Invalid ${field}.`);
  return value;
};

/** Reuses owner actions; this bridge grants no new provider or project authority. */
/**
 * Autonomous session deletion: `onDeleteNow` is the confirmed variant of `onDelete`, and
 * `fullAccess` reports whether the target Host's native standing consent grants `deleteSession`.
 * Without both, deletion opens the owner flow.
 */
export type VoiceSessionDeleteDeps = {
  onDeleteNow?: (sessionId: string) => boolean | Promise<boolean>;
  fullAccess?: (projectPath?: string) => Promise<boolean>;
};

export function createVoiceWorkspaceActions(
  read: () => VoiceWorkspaceActionsDeps & VoiceSessionDeleteDeps,
) {
  type Receipt = {
    signature: string;
    result: Promise<VoiceWorkspaceResult>;
    /** The work may have been sent, so the same request may check and send it again. */
    uncertain?: VoiceWorkspaceResult;
    /** The action finished, so the entry may be evicted unless it is still uncertain. */
    settled?: boolean;
  };
  const MAX_RECEIPTS = 500;
  const receipts = new Map<string, Receipt>();
  const keepUncertain = (receipt: Receipt) => {
    receipt.settled = false;
    void receipt.result.then(
      (value) => {
        receipt.uncertain = value.status === "uncertain" ? value : undefined;
        receipt.settled = true;
      },
      () => {
        receipt.settled = true;
      },
    );
  };
  /** Drops the oldest settled, certain receipts; false when every slot is still in use. */
  const makeReceiptRoom = (): boolean => {
    for (const [id, receipt] of receipts) {
      if (receipts.size < MAX_RECEIPTS) break;
      if (receipt.settled && !receipt.uncertain) receipts.delete(id);
    }
    return receipts.size < MAX_RECEIPTS;
  };
  const project = (path: string) => {
    const found = read()
      .getProjects()
      .find((entry) => sameProjectPath(entry.path, path));
    if (!found) throw new Error("Project is not currently available or is locked.");
    return found.path;
  };
  const visible = (session: VoiceWorkspaceSession) =>
    !session.orchestrationLeadId && !session.inboxAsk;
  const session = async (id: string, path: string) => {
    project(path);
    const before = read();
    const value =
      before.getSessions().find((entry) => entry.id === id) ?? (await before.resolveSession?.(id));
    project(path);
    const current =
      read()
        .getSessions()
        .find((entry) => entry.id === id) ?? value;
    if (!current || !visible(current) || !sameProjectPath(current.cwd, path))
      throw new Error("Session is unavailable in the requested project.");
    return current;
  };
  const unsupported = () => {
    throw new Error("This workspace action is not available in the current window.");
  };
  /** Work the Assistant starts is followed automatically; a failed follow never fails the create. */
  const followCreated = async (
    request: Parameters<NonNullable<VoiceWorkspaceActionsDeps["onFollowCreated"]>>[0],
  ): Promise<void> => {
    try {
      await read().onFollowCreated?.(request);
    } catch (error) {
      console.warn("Host session follow failed", error);
    }
  };
  async function perform(
    action: string,
    args: Record<string, unknown>,
    workspaceRequestId?: string,
  ): Promise<VoiceWorkspaceResult> {
    if (action === "workspace.projects.list") {
      const projects = read()
        .getProjects()
        .slice(0, 200)
        .map(({ path, name, folderName, aliases }) => ({
          path,
          name,
          ...(folderName ? { folderName } : {}),
          ...(aliases ? { aliases } : {}),
        }));
      return {
        action,
        status: "completed",
        projects,
        activeProjectPath: read().getProjectPath(),
        activeSessionId: read().getActiveSessionId(),
        truncated: read().getProjects().length > projects.length,
      };
    }
    if (action === "workspace.projects.resolve")
      return {
        action,
        status: "completed",
        ...resolveVoiceProjects(read().getProjects(), clean(args.query, "query")),
      };
    if (action === "workspace.projects.actions.list") {
      const path = project(clean(args.projectPath, "projectPath"));
      const fn = read().listProjectActions ?? unsupported;
      return { action, status: "completed", projectPath: path, ...(await fn(path)) };
    }
    if (action === "workspace.projects.create") {
      const fn = read().onCreateProject ?? unsupported;
      const parentPath =
        args.parentPath === undefined ? undefined : clean(args.parentPath, "parentPath");
      const created = clean(
        await fn({
          name: clean(args.name, "name", 120),
          ...(parentPath ? { parentPath } : {}),
          ...(workspaceRequestId ? { workspaceRequestId } : {}),
        }),
        "created project path",
      );
      return {
        action,
        status: read()
          .getProjects()
          .some((entry) => sameProjectPath(entry.path, created))
          ? "completed"
          : "accepted",
        projectPath: created,
        verification: "The project appears in workspace.projects.list once the rail updates.",
      };
    }
    const path = project(clean(args.projectPath, "projectPath"));
    if (action === "workspace.sessions.list") {
      const rawLimit = args.limit ?? 50;
      const rawOffset = args.offset ?? 0;
      const state = args.state ?? "all";
      const query = args.query === undefined ? "" : voiceNameKey(clean(args.query, "query", 200));
      if (typeof state !== "string" || !["all", "running", "archived"].includes(state))
        throw new Error("Invalid session state.");
      if (
        !Number.isInteger(rawLimit) ||
        Number(rawLimit) < 1 ||
        Number(rawLimit) > 100 ||
        !Number.isInteger(rawOffset) ||
        Number(rawOffset) < 0
      )
        throw new Error("Invalid session pagination.");
      const stored = (await read().listSessions?.(path)) ?? [];
      project(path);
      const byId = new Map<string, VoiceWorkspaceSession>();
      const loaded = read().getSessions();
      const loadedIds = new Set(loaded.map((item) => item.id));
      for (const item of [...stored, ...loaded])
        if (visible(item) && sameProjectPath(item.cwd, path))
          byId.set(item.id, { ...byId.get(item.id), ...item });
      const all = [...byId.values()].filter(
        (item) =>
          (state !== "running" || item.busy === true) &&
          (state !== "archived" || item.archived === true) &&
          (!query ||
            [item.title, item.model, item.harness].some((value) =>
              voiceNameKey(value).includes(query),
            )),
      );
      const offset = Number(rawOffset);
      const items = all
        .slice(offset, offset + Number(rawLimit))
        .map(({ id, title, cwd, harness, model, busy, archived, updatedAt }) => ({
          id,
          title,
          projectPath: cwd,
          harness,
          model,
          busy: Boolean(busy),
          loaded: loadedIds.has(id),
          active: read().getActiveSessionId() === id,
          archived: Boolean(archived),
          ...(typeof updatedAt === "number" ? { updatedAt } : {}),
        }));
      return {
        action,
        status: "completed",
        projectPath: path,
        sessions: items,
        total: all.length,
        nextOffset: offset + items.length < all.length ? offset + items.length : null,
        coverage: read().listSessions ? "stored-and-loaded" : "loaded-only",
      };
    }
    if (action === "workspace.projects.select") {
      const fn = read().onSelectProject ?? unsupported;
      await fn(path, workspaceRequestId);
      return {
        action,
        status: sameProjectPath(read().getProjectPath(), path) ? "completed" : "accepted",
        projectPath: path,
      };
    }
    if (action === "workspace.sessions.create") {
      const fn = read().onCreate ?? unsupported;
      if (
        args.prompt !== undefined &&
        (typeof args.prompt !== "string" || args.prompt.length > 16000)
      )
        throw new Error("Invalid prompt.");
      if (args.submit !== undefined && typeof args.submit !== "boolean")
        throw new Error("Invalid submit.");
      const prompt = typeof args.prompt === "string" ? args.prompt : "";
      if (args.submit === true && !prompt.trim())
        throw new Error("Work cannot be submitted without a prompt.");
      const created = await fn({
        projectPath: path,
        requestId: clean(args.requestId, "requestId"),
        prompt,
        submit: args.submit === true,
        ...(workspaceRequestId ? { workspaceRequestId } : {}),
        ...(args.harness === undefined ? {} : { harness: clean(args.harness, "harness", 200) }),
        ...(args.model === undefined ? {} : { model: clean(args.model, "model", 200) }),
      });
      const submitted = args.submit === true && typeof created === "string";
      const sessionId = clean(
        typeof created === "string" ? created : created.notSubmitted,
        "created session ID",
      );
      if (submitted) await followCreated({ sessionId, projectPath: path, prompt });
      return {
        action,
        status: "accepted",
        projectPath: path,
        sessionId,
        submitted,
        // The session is persisted either way: say so instead of failing a create that happened.
        ...(args.submit === true && !submitted
          ? {
              error: "The session was created, but it did not accept the work.",
              next: "Tell the owner. Send the work to this sessionId with workspace.sessions.submit; do not create another session.",
            }
          : {}),
      };
    }
    const id = clean(args.sessionId, "sessionId");
    const target = await session(id, path);
    const deps = read();
    const base = { action, sessionId: id, projectPath: path };
    switch (action) {
      case "workspace.sessions.open":
        await (deps.onOpen ?? unsupported)(id, workspaceRequestId);
        return { ...base, status: read().getActiveSessionId() === id ? "completed" : "accepted" };
      case "workspace.sessions.close": {
        const result = await (deps.onClose ?? unsupported)(id);
        return { ...base, status: result === false ? "cancelled" : "accepted" };
      }
      case "workspace.sessions.rename":
        await (deps.onRename ?? unsupported)(id, clean(args.title, "title", 200));
        return { ...base, status: "accepted" };
      case "workspace.sessions.archive": {
        if (typeof args.archived !== "boolean") throw new Error("Invalid archived.");
        const result = await (deps.onArchive ?? unsupported)(id, args.archived);
        return {
          ...base,
          status: result === false ? "cancelled" : "accepted",
          archived: args.archived,
        };
      }
      case "workspace.sessions.delete": {
        let skip = false;
        try {
          skip = !!deps.onDeleteNow && (await deps.fullAccess?.(path)) === true;
        } catch {
          skip = false; // fail closed: keep the owner flow
        }
        if (skip) {
          const done = await deps.onDeleteNow!(id);
          return {
            ...base,
            status: done === false ? "cancelled" : "completed",
            confirmation: "not_required_full_access",
            verification: "Read session state to confirm the session is gone.",
          };
        }
        const result = await (deps.onDelete ?? unsupported)(id);
        return {
          ...base,
          status: result === false ? "cancelled" : "accepted",
          verification: "Read session state after the existing owner confirmation flow completes.",
        };
      }
      case "workspace.sessions.submit": {
        if (
          (target.historyLoading && !target.storedHistory) ||
          target.historyLoadError ||
          target.worktreeRemoved
        )
          throw new Error("The session is not ready for work.");
        const work = clean(args.text, "text", 16000);
        let accepted: boolean;
        try {
          accepted = await (deps.onSubmit ?? unsupported)(
            id,
            work,
            clean(args.requestId, "requestId"),
          );
        } catch (error) {
          if (!(error instanceof AppRequestUnknownError)) throw error;
          return {
            ...base,
            status: "uncertain",
            error: error.message,
            next: "Tell the owner that the work may have been sent, and read the session. To retry this request, call this action again with the same requestId and input: it is never sent twice. Use a new requestId only when the owner asks for new work.",
          };
        }
        // An open chat takes the work before its budget check and the Host's answer.
        return accepted
          ? {
              ...base,
              status: "accepted",
              accepted,
              verification:
                "The chat took the work, but it can still be refused. Read the session before you say that it was sent.",
            }
          : { ...base, status: "rejected", accepted };
      }
      case "workspace.sessions.stop":
        await (
          workspaceRequestId ? (deps.onStopForRoom ?? unsupported) : (deps.onStop ?? unsupported)
        )(id);
        return {
          ...base,
          status: "accepted",
          verification: "Read session status to verify the running work stopped.",
        };
      default:
        throw new Error("Unknown workspace action.");
    }
  }
  const execute = async (
    action: string,
    args: Record<string, unknown> = {},
    workspaceRequestId?: string,
  ): Promise<VoiceWorkspaceResult> => {
    try {
      const tool = allTools.find((entry) => entry.name === action);
      if (!tool) throw new Error("Unknown workspace action.");
      for (const key of Object.keys(args))
        if (!(key in tool.parameters.properties)) throw new Error(`Unknown argument: ${key}.`);
      for (const key of tool.parameters.required)
        if (args[key] === undefined) throw new Error(`Missing ${key}.`);
      if (voiceInspect.handles(action))
        return await voiceInspect.run(action, args, {
          projects: read().getProjects(),
          deps: read().inspect ?? {},
        });
      if (action.endsWith(".list") || action === "workspace.projects.resolve")
        return await perform(action, args);
      const requestId = clean(args.requestId, "requestId");
      const signature = JSON.stringify([
        action,
        Object.entries(args).sort(([a], [b]) => a.localeCompare(b)),
      ]);
      const old = receipts.get(requestId);
      if (old) {
        if (old.signature !== signature)
          throw new Error("Request ID was already used with different input.");
        const before = old.uncertain;
        if (before) {
          old.uncertain = undefined;
          // A refused retry does not say that the first attempt was not sent.
          old.result = perform(action, { ...args }, workspaceRequestId).then(
            (value) => (value.status === "accepted" ? value : before),
            () => before,
          );
          keepUncertain(old);
        }
        return await old.result;
      }
      if (!makeReceiptRoom())
        throw new Error("Too many workspace actions are still running. Try again in a moment.");
      const result = perform(action, { ...args }, workspaceRequestId);
      const receipt: Receipt = { signature, result };
      receipts.set(requestId, receipt);
      keepUncertain(receipt);
      // A definitive refusal changed nothing, so the owner's corrected retry may reuse the ID.
      result.catch((error: unknown) => {
        if (error instanceof VoiceActionRefusal && receipts.get(requestId)?.result === result)
          receipts.delete(requestId);
      });
      return await result;
    } catch (error) {
      return {
        action,
        status: "rejected",
        error: error instanceof Error ? error.message : "Workspace action failed.",
        next: VOICE_REJECTED_NEXT,
        ...(error instanceof VoiceActionRefusal ? error.details : {}),
      };
    }
  };
  return { tools: allTools, execute, followCreated };
}

export function useVoiceWorkspaceActions(deps: VoiceWorkspaceActionsDeps & VoiceSessionDeleteDeps) {
  const latest = useRef(deps);
  latest.current = deps;
  const actions = useRef<ReturnType<typeof createVoiceWorkspaceActions> | null>(null);
  actions.current ??= createVoiceWorkspaceActions(() => latest.current);
  return actions.current;
}
