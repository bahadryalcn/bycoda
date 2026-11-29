import { setAutomaticSubagentCatalogReader } from "../../../integrations/harness/core/automaticSubagents";
import { subagentCatalogModels } from "../../../shared/model/automaticSubagents";
import { HARNESSES } from "../../../shared/model/harnessIdentity";
import { modelsFor, isModelEnabled, isPickerProviderVisible } from "../../sessions/public/models";
import { defaultProviderAccountId } from "../../providers/public/providerAccounts";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupAncestorIds,
  projectGroupIdsToExpand,
} from "../../projects/public/projectGroups";
import {
  groupProviderKey,
  setProjectGroupChainReader,
  setProjectGroupMembersReader,
} from "../../sessions/public/projectProviders";

const GROUP_KEY_PREFIX = groupProviderKey("");

setAutomaticSubagentCatalogReader(() => ({
  models: subagentCatalogModels(
    Object.fromEntries(
      // A provider turned off in Settings offers no automatic subagents.
      HARNESSES.map((id) => [
        id,
        isPickerProviderVisible(id)
          ? modelsFor(id).filter((model) => isModelEnabled(model.id))
          : [],
      ]),
    ),
  ),
  defaultAccounts: {
    claude: defaultProviderAccountId("claude"),
    codex: defaultProviderAccountId("codex"),
  },
}));

// Group defaults layer under project defaults: a project (or group key) reads its groups, nearest first.
setProjectGroupChainReader((key) => {
  const groups = loadProjectGroups();
  const assignments = loadProjectGroupAssignments(groups);
  return key.startsWith(GROUP_KEY_PREFIX)
    ? projectGroupAncestorIds(key.slice(GROUP_KEY_PREFIX.length), groups, assignments)
    : projectGroupIdsToExpand(key, groups, assignments);
});
setProjectGroupMembersReader(() => Object.keys(loadProjectGroupAssignments(loadProjectGroups())));

let started = false;

/** Defer Host reads until the renderer has mounted and had a chance to paint. */
export function startRendererModelRoutingAfterPaint(): () => void {
  if (started || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window))
    return () => {};

  let frame = window.requestAnimationFrame(() => {
    frame = window.requestAnimationFrame(() => {
      if (started) return;
      started = true;
      void import("./delegation")
        .then(({ startDelegationProfileSync }) => startDelegationProfileSync())
        .catch(() => undefined);
      void import("../model/liveCatalogFacts")
        .then(({ startLocalLiveCatalogFactsSync }) => startLocalLiveCatalogFactsSync(10_000))
        .catch(() => undefined);
    });
  });
  return () => window.cancelAnimationFrame(frame);
}
