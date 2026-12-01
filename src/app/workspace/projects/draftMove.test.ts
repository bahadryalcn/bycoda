// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../../features/connections/model/protocol";
import {
  rememberRemotePendingWorktree,
  remotePendingWorktree,
} from "../../../features/connections/model/connections";
import {
  draftCreateRequestKey,
  draftCreationKey,
} from "../../../features/connections/model/draftCreation";
import {
  draftTarget,
  saveDraftTarget,
  type DraftTarget,
} from "../../../features/connections/model/draftTarget";
import {
  replaceLocalHostProjects,
  setLocalHostMachine,
} from "../../../features/connections/model/localHostState";
import { remotePath } from "../../../features/connections/model/remoteProjects";
import { beginSend } from "../../../features/connections/model/sendInProgress";
import {
  hostSessionBinding,
  saveHostSessionBinding,
} from "../../../features/connections/model/sessionExecutionBinding";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { canMoveDraft, leaveDraftPlace, moveDraft } from "./draftMove";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

const choice: DraftTarget = {
  harness: "claude",
  model: "claude:opus-4.6",
  settings: { effort: "high" },
  mode: "auto-accept-edits",
  chosen: "model",
};
/** An unsent local draft with the owner its pane records. */
function localDraft(): Session {
  const draft = newSession("codex", "G:/work/shop");
  return saveHostSessionBinding(draft, hostSessionBinding(draft)!);
}

beforeEach(() => {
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

it("keeps the chosen target and leaves its account open, there and back", () => {
  let draft = localDraft();
  saveDraftTarget(draft.id, choice);
  for (const cwd of ["G:/work/blog", remotePath("build", "/work/shop"), "G:/work/shop"]) {
    const moved = moveDraft(draft, cwd);
    expect(moved).toMatchObject({
      harness: "claude",
      model: "claude:opus-4.6",
      modelSettings: { effort: "high" },
      runtimeMode: "auto-accept-edits",
      providerAccountId: undefined,
    });
    leaveDraftPlace(draft, moved);
    expect(draftTarget(draft.id)).toEqual(choice);
    draft = moved;
  }
});

it("keeps a chosen account on the same computer only", () => {
  const draft = localDraft();
  saveDraftTarget(draft.id, { ...choice, account: "picked" });
  const blog = moveDraft(draft, "G:/work/blog");
  leaveDraftPlace(draft, blog);
  expect(blog.providerAccountId).toBe("picked");
  expect(draftTarget(draft.id)?.account).toBe("picked");
  const build = moveDraft(blog, remotePath("build", "/work/shop"));
  leaveDraftPlace(blog, build);
  expect(build.providerAccountId).toBeUndefined();
  expect(draftTarget(draft.id)).toEqual(choice);
});

describe("the advisor and subagents of a moved draft", () => {
  const ref = (harness: "claude" | "codex", account?: string) => ({
    harness,
    model: `${harness}:chosen`,
    ...(account ? { providerAccountId: account } : {}),
  });
  const settings = {
    effort: "high",
    crossAdvisor: JSON.stringify({ ...ref("claude", "default"), accountChosen: true }),
    crossSubagents: JSON.stringify([ref("codex", "default"), ref("codex", "work")]),
    crossSubagentMaxEffort: "high",
    imageModels: '["image"]',
  };
  const build = remotePath("build", "/work/shop");
  const move = (draft: Session, cwd: string) => {
    const moved = moveDraft(draft, cwd);
    leaveDraftPlace(draft, moved);
    return moved;
  };

  it("keep their accounts on the same computer, and lose them for good on another one", () => {
    let draft = localDraft();
    const saved: DraftTarget = { ...choice, settings };
    saveDraftTarget(draft.id, saved);
    draft = move(draft, "G:/work/blog");
    expect(draftTarget(draft.id)).toEqual(saved);
    for (const cwd of [build, "G:/work/shop"]) {
      draft = move(draft, cwd);
      const kept = draftTarget(draft.id)!;
      expect(kept).toMatchObject({ model: choice.model, helperAccountsOpen: true });
      expect(JSON.parse(kept.settings.crossAdvisor!)).toEqual(ref("claude"));
      // The two accounts of one model are one subagent there.
      expect(JSON.parse(kept.settings.crossSubagents!)).toEqual([ref("codex")]);
      expect(kept.settings).toMatchObject({
        effort: "high",
        crossSubagentMaxEffort: "high",
        imageModels: '["image"]',
      });
      expect(draft.modelSettings).toEqual(kept.settings);
    }
  });

  it("stay open when they had no account, and Off and Automatic stay as they are", () => {
    const draft = localDraft();
    saveDraftTarget(draft.id, {
      ...choice,
      settings: { crossAdvisor: JSON.stringify(ref("codex")) },
    });
    move(draft, build);
    expect(draftTarget(draft.id)?.helperAccountsOpen).toBe(true);
    for (const crossSubagents of ["auto", "[]"]) {
      const off = { ...choice, settings: { crossAdvisor: "null", crossSubagents } };
      saveDraftTarget(draft.id, off);
      move(draft, build);
      expect(draftTarget(draft.id)).toEqual(off);
    }
  });

  it("do not move from this computer's defaults when the draft has no target", () => {
    const draft = { ...localDraft(), modelSettings: settings };
    const { modelSettings } = move(draft, build);
    for (const id of ["crossAdvisor", "crossSubagents", "imageModels"])
      expect(modelSettings).not.toHaveProperty(id);
  });

  it("leave no old accounts in storage when the new target cannot be saved", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const draft = localDraft();
    saveDraftTarget(draft.id, { ...choice, account: "picked", settings });
    const key = Object.keys(localStorage).find((id) => id.startsWith("bycoda.draftTarget:"))!;
    expect(localStorage.getItem(key)).toContain("picked");
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation((id) => {
      if (id === key) throw new Error("QuotaExceededError");
    });
    try {
      move(draft, build);
    } finally {
      full.mockRestore();
    }
    expect(localStorage.getItem(key)).toBeNull();
    expect(draftTarget(draft.id)?.helperAccountsOpen).toBe(true);
  });
});

it("takes the new place's defaults when the draft has no target yet", () => {
  const draft = localDraft();
  leaveDraftPlace(draft, moveDraft(draft, remotePath("build", "/work/shop")));
  expect(draftTarget(draft.id)).toBeUndefined();
});

it("never moves a draft while a pane is sending its first message", () => {
  const draft = localDraft();
  const end = beginSend(draft.id);
  expect(canMoveDraft(draft)).toBe(false);
  end();
  expect(canMoveDraft(draft)).toBe(true);
});

it("never moves a draft whose saved create may still start it", () => {
  const draft = localDraft();
  localStorage.setItem(`bycoda.unfinishedCreate:${draft.id}`, "saved before a restart");
  expect(canMoveDraft(draft)).toBe(false);
  expect(canMoveDraft(localDraft())).toBe(true);
});

it("takes no waiting account along", () => {
  const waiting: Session = { ...localDraft(), nextProviderAccountId: "work" };
  expect(moveDraft(waiting, "G:/work/blog").nextProviderAccountId).toBeUndefined();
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
