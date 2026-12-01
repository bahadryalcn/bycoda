// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../../features/connections/model/protocol";
import {
  rememberRemotePendingWorktree,
  remotePendingWorktree,
} from "../../../features/connections/model/connections";
import { useDraftChoice } from "../../../features/connections/model/draftChoice";
import {
  draftCreateRequestKey,
  draftCreationKey,
  draftSeededKey,
} from "../../../features/connections/model/draftCreation";
import {
  replaceLocalHostProjects,
  setLocalHostMachine,
} from "../../../features/connections/model/localHostState";
import { remotePath } from "../../../features/connections/model/remoteProjects";
import type { Configuration } from "../../../features/connections/model/remoteSessionTypes";
import {
  hostSessionBinding,
  saveHostSessionBinding,
} from "../../../features/connections/model/sessionExecutionBinding";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { canMoveDraft, leaveDraftPlace, moveDraft } from "./draftMove";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

const choice: Configuration = {
  harness: "claude",
  model: "claude:opus-4.6",
  settings: { effort: "high" },
  mode: "auto-accept-edits",
  providerAccountId: "old-account",
};
let cleanup: (() => void) | undefined;

/** Mounts what a draft's pane publishes. */
function showChoice(session: Session) {
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      createElement(function Pane() {
        useDraftChoice(session.id, choice);
        return null;
      }),
    ),
  );
  cleanup = () => act(() => root.unmount());
}

/** An unsent local draft with the owner its pane records. */
function localDraft(): Session {
  const draft = newSession("codex", "G:/work/shop");
  return saveHostSessionBinding(draft, hostSessionBinding(draft)!);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocalHostMachine({
    id: "m",
    environmentId: "home",
    kind: "local-sync",
  } as unknown as RemoteMachine);
  replaceLocalHostProjects([
    { id: "shop", cwd: "G:/work/shop", name: "shop" },
    { id: "blog", cwd: "G:/work/blog", name: "blog" },
  ]);
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

it("gives a moved draft the new project's owner and keeps its id", () => {
  const draft = localDraft();
  expect(canMoveDraft(draft)).toBe(true);
  const moved = moveDraft(draft, "G:/work/blog");
  leaveDraftPlace(draft, moved);
  expect(moved.id).toBe(draft.id);
  expect(hostSessionBinding(moved)).toMatchObject({ projectId: "blog", created: false });
});

it("does not keep this computer as the owner of a draft that moves to another one", () => {
  const draft = localDraft();
  const moved = moveDraft(draft, remotePath("build", "/work/shop"));
  leaveDraftPlace(draft, moved);
  expect(hostSessionBinding(moved)).toBeUndefined();
});

it("never moves a draft the Host has", () => {
  const draft = localDraft();
  const sent = saveHostSessionBinding(draft, { ...hostSessionBinding(draft)!, created: true });
  expect(canMoveDraft(sent)).toBe(false);
});

it("keeps the shown model and settings, but not the old project's account", () => {
  const draft = localDraft();
  showChoice(draft);
  expect(moveDraft(draft, remotePath("build", "/work/shop"))).toMatchObject({
    harness: "claude",
    model: "claude:opus-4.6",
    modelSettings: expect.objectContaining({ effort: "high" }),
    runtimeMode: "auto-accept-edits",
    providerAccountId: undefined,
  });
  const local = moveDraft(draft, "G:/work/blog");
  expect(local).toMatchObject({ harness: "claude", model: "claude:opus-4.6" });
  expect(local.providerAccountId).not.toBe("old-account");
  leaveDraftPlace(draft, local);
  expect(localStorage.getItem(draftSeededKey("home", draft.id, "G:/work/blog"))).toBe("1");
});

it("clears the picked worktree and replaces a create request the Host refused", () => {
  const draft = localDraft();
  const requestKey = (cwd: string) =>
    draftCreateRequestKey(draftCreationKey("home", { id: draft.id, cwd }));
  rememberRemotePendingWorktree(draft.id, "G:/work/shop-tree");
  localStorage.setItem(requestKey("G:/work/shop"), "refused");
  leaveDraftPlace(draft, moveDraft(draft, "G:/work/blog"));
  expect(remotePendingWorktree(draft.id)).toBeUndefined();
  const renewed = localStorage.getItem(requestKey("G:/work/blog"));
  expect(renewed).toBeTruthy();
  expect(renewed).not.toBe("refused");
});

it("keeps the first create request id when the Host refused nothing", () => {
  const draft = localDraft();
  leaveDraftPlace(draft, moveDraft(draft, "G:/work/blog"));
  const key = draftCreateRequestKey(
    draftCreationKey("home", { id: draft.id, cwd: "G:/work/blog" }),
  );
  expect(localStorage.getItem(key)).toBeNull();
});
