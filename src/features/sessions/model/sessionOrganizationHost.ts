import {
  cachedRemoteSessionSummaries,
  describeRemoteHost,
  remoteMachineFor,
  remoteRequest,
  remoteSessionFor,
} from "../../connections/public/connections";
import { remoteProjectFor } from "../../connections/public/remoteProjects";
import {
  ensureLocalHost,
  localHostProject,
  localHostSessionRow,
} from "../../connections/public/localHost";
import {
  isRemoteProjectPath,
  normalizeProjectPath,
  sameProjectPath,
} from "../../projects/public/recents";
import {
  SESSION_LAYOUT_CAPABILITY,
  SessionLayoutResultSchema,
  SessionLayoutSchema,
  type LayoutRequest,
  type SessionLayout,
} from "../../../shared/model/host-contracts/session-layout";
import {
  allGroupPaths,
  announceLayout,
  cacheKey,
  cachedCopy,
  hasRegisteredGroup,
  combinedLayout,
  draftPlacements,
  finishFolderDraft,
  groupPaths,
  handoverKey,
  nativeLayout,
  rowKey,
  saveCollapse,
  setLayoutSupport,
} from "./sessionOrganizationCache";
import { layoutEdits, sharedLayout } from "./sessionOrganizationEdits";
import { validateLayout } from "../../../shared/model/sessionLayout";
import { parseFolders, saveSessionFolders, type SessionFolder } from "./sessionFolders";
import { parseSessionOrder, type SessionOrder } from "./sessionOrder";

async function owner(cwd: string) {
  const remote = remoteProjectFor(cwd);
  const local = !isRemoteProjectPath(cwd) ? await ensureLocalHost() : undefined;
  const projectId = remote?.projectId ?? (local && localHostProject(cwd)?.id);
  const environmentId = remote?.environmentId ?? local?.environmentId;
  const machineId =
    local?.machineId ?? (remote && (await remoteMachineFor(remote.environmentId))?.id);
  if (!projectId || !environmentId || !machineId) throw new Error("Project Host unavailable");
  const { capabilities } = await describeRemoteHost({ id: machineId, environmentId });
  const supported = capabilities?.includes(SESSION_LAYOUT_CAPABILITY) === true;
  setLayoutSupport(cwd, supported);
  return { environmentId, projectId, machineId, supported };
}

type Owner = Awaited<ReturnType<typeof owner>>;
async function exchange(
  cwd: string,
  target: Owner,
  request?: Omit<LayoutRequest, "projectId">,
  { preserveLocal = false } = {},
) {
  const { machineId, environmentId, projectId } = target;
  const send = (operationId?: string) =>
    remoteRequest<unknown>(
      machineId,
      request && !operationId ? "projects.sessionLayout.apply" : "projects.sessionLayout.read",
      operationId ? { projectId, operationId } : { projectId, ...request },
      false,
      request?.gesture.kind === "edit",
      environmentId,
    );
  let result;
  try {
    result = SessionLayoutResultSchema.parse(await send());
  } catch (applyError) {
    if (!request) throw applyError;
    // A missing reply is not permission to issue a second gesture.
    try {
      result = SessionLayoutResultSchema.parse(await send(request.operationId));
    } catch (receiptError) {
      const primary = applyError instanceof Error ? applyError.message : String(applyError);
      const detail = receiptError instanceof Error ? receiptError.message : String(receiptError);
      throw new Error(`${primary} (receipt check failed: ${detail})`, {
        cause: { applyError, receiptError },
      });
    }
    if (!result.applied) throw applyError;
  }
  validateLayout(result);
  const previous = cachedCopy(cwd);
  // A failed import leaves the original local row as the only copy.
  if (preserveLocal && !previous && result.revision === 0) return false;
  if (
    previous?.environmentId === environmentId &&
    previous.projectId === projectId &&
    previous.revision >= result.revision
  )
    return true;
  localStorage.setItem(cacheKey(cwd), JSON.stringify({ ...result, environmentId, projectId }));
  announceLayout(cwd);
  return true;
}

const legacyReads = new Map<string, { raw: string; value: Record<string, unknown> }>();
function legacy(key: string): Record<string, unknown> {
  const raw = localStorage.getItem(key) ?? "{}";
  const previous = legacyReads.get(key);
  if (previous?.raw === raw) return previous.value;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  legacyReads.set(key, { raw, value });
  return value;
}

export function legacyPaths() {
  return [
    ...new Set([
      ...Object.keys(legacy("bycoda.sessionFolders")),
      ...Object.keys(legacy("bycoda.sessionOrder")),
    ]),
  ];
}

type HandoverOutcome = "ok" | "blocked" | "failed";
export type SyncLayoutOutcome = boolean | "blocked";

const blockedByStorage = new WeakMap<object, Map<string, string>>();
const fallbackBlocked = new Map<string, string>();
function blockedHandovers(): Map<string, string> {
  if (typeof localStorage !== "object" || !localStorage) return fallbackBlocked;
  let map = blockedByStorage.get(localStorage);
  if (!map) {
    map = new Map<string, string>();
    blockedByStorage.set(localStorage, map);
  }
  return map;
}

async function handover(cwd: string, target: Owner, linked: boolean): Promise<HandoverOutcome> {
  const folders = legacy("bycoda.sessionFolders");
  const order = legacy("bycoda.sessionOrder");
  const blocked = blockedHandovers();
  const keys = new Set([normalizeProjectPath(cwd), rowKey(cwd)]);
  let outcome: HandoverOutcome = "ok";
  for (const key of new Set([...Object.keys(folders), ...Object.keys(order)])) {
    if (![...keys].some((entry) => sameProjectPath(entry, key))) continue;
    const marker = handoverKey(target.environmentId, cwd, key);
    const prior = localStorage.getItem(marker);
    if (prior === "done" || prior === "partial") continue;
    const raw = folders[key];
    const payloadDigest = JSON.stringify([raw ?? null, order[key] ?? null]);
    if (blocked.get(marker) === payloadDigest) {
      if (outcome === "ok") outcome = "blocked";
      continue;
    }
    blocked.delete(marker);
    const items = parseFolders(raw, true);
    const skipped = raw !== undefined && (!Array.isArray(raw) || raw.length !== items.length);
    saveCollapse(cwd, items, true);
    let layout: SessionLayout;
    try {
      layout = SessionLayoutSchema.parse(sharedLayout(items, parseSessionOrder(order[key])));
      validateLayout(layout);
    } catch (error) {
      blocked.set(marker, payloadDigest);
      console.warn("Legacy session layout import blocked", { cwd, key, error });
      if (outcome === "ok") outcome = "blocked";
      continue;
    }
    if (!layout.folders.length && !Object.keys(layout.order).length) continue;
    if (isRemoteProjectPath(cwd)) {
      const hostId = (id: string) => remoteSessionFor(id) ?? id;
      for (const folder of layout.folders) folder.sessionIds = folder.sessionIds.map(hostId);
      for (const list of ["loose", "pinned"] as const)
        if (layout.order[list]) layout.order[list] = layout.order[list].map(hostId);
    }
    const transfer = async () => {
      const previous = localStorage.getItem(marker);
      if (previous === "done" || previous === "partial") return;
      const operationId = previous ?? crypto.randomUUID();
      localStorage.setItem(marker, operationId);
      await exchange(cwd, target, { operationId, gesture: { kind: "import", layout, linked } });
      // Keep the original untouched for other linked Hosts and rollback.
      localStorage.setItem(marker, skipped ? "partial" : "done");
    };
    try {
      if (typeof navigator !== "undefined" && navigator.locks)
        await navigator.locks.request(marker, transfer);
      else await transfer();
    } catch {
      outcome = "failed";
    }
  }
  return outcome;
}

const reading = new Map<string, Promise<SyncLayoutOutcome>>();
export function syncLayout(cwd: string, linked: boolean): Promise<SyncLayoutOutcome> {
  const key = cacheKey(cwd);
  const inflight = reading.get(key);
  if (inflight) return inflight;
  const read = owner(cwd)
    .then(async (target): Promise<SyncLayoutOutcome> => {
      if (!target.supported) return true;
      const handoverStatus = await handover(cwd, target, linked).catch(
        (): HandoverOutcome => "failed",
      );
      if (!(await exchange(cwd, target, undefined, { preserveLocal: handoverStatus !== "ok" }))) {
        return handoverStatus === "blocked" ? "blocked" : false;
      }
      for (const draft of draftPlacements(cwd)) {
        const id = isRemoteProjectPath(cwd)
          ? remoteSessionFor(draft.sessionId)
          : localHostSessionRow(draft.sessionId)?.summary.id;
        if (!id) continue;
        const allPaths = allGroupPaths(cwd);
        const paths = groupPaths(cwd);
        if (!paths.length) continue;
        const { layout, aliases } = combinedLayout(paths);
        if (!layout) continue;
        const next = structuredClone(layout);
        if (next.folders.some((item) => item.sessionIds.includes(id))) {
          finishFolderDraft(cwd, draft.operationId);
          continue;
        }
        let targetFolderId = next.folders.some((entry) => entry.id === draft.folderId)
          ? draft.folderId
          : undefined;
        if (!targetFolderId) {
          for (const map of aliases.values()) {
            const mapped = map.get(draft.folderId);
            if (mapped && next.folders.some((entry) => entry.id === mapped)) {
              targetFolderId = mapped;
              break;
            }
          }
        }
        const folder = targetFolderId
          ? next.folders.find((entry) => entry.id === targetFolderId)
          : undefined;
        if (!folder) {
          const fullCopiesKnown = !linked || (hasRegisteredGroup(cwd) && allPaths.length > 1);
          const allCopiesConfirmed =
            fullCopiesKnown &&
            allPaths.length > 0 &&
            allPaths.length === paths.length &&
            allPaths.every((path) => aliases.has(path));
          if (allCopiesConfirmed) finishFolderDraft(cwd, draft.operationId);
          continue;
        }
        folder.sessionIds.push(id);
        await writeLayout(cwd, paths, layout, next, draft.operationId);
        finishFolderDraft(cwd, draft.operationId);
      }
      return handoverStatus === "blocked" ? "blocked" : handoverStatus === "ok";
    })
    .finally(() => reading.delete(key));
  reading.set(key, read);
  return read;
}

function forCopy(
  layout: SessionLayout,
  aliases: Map<string, string>,
  belongs: (id: string) => boolean,
) {
  const localId = (id: string) => aliases.get(id) ?? id;
  const order: SessionOrder = {};
  for (const list of ["loose", "pinned"] as const)
    if (layout.order[list]) order[list] = layout.order[list].filter(belongs);
  return {
    folders: layout.folders.map((folder) => ({
      ...folder,
      id: localId(folder.id),
      parentId: folder.parentId && localId(folder.parentId),
      sessionIds: folder.sessionIds.filter(belongs),
    })),
    order,
  };
}

export async function writeLayout(
  cwd: string,
  paths: string[],
  before: SessionLayout,
  next: SessionLayout,
  operationId: string,
  displayedFolders?: SessionFolder[],
) {
  const linked = paths.length > 1;
  if (!cachedCopy(cwd)) await syncLayout(cwd, linked);
  if (!nativeLayout(cwd)) {
    // Before discovery the displayed list may have contained only a linked peer.
    if (!displayedFolders || paths.some((path) => !sameProjectPath(path, cwd) && cachedCopy(path)))
      throw new Error("Session layout unavailable");
    return saveSessionFolders(cwd, displayedFolders, next.order);
  }
  if (!cachedCopy(cwd)) throw new Error("Session layout unavailable");
  const owners = new Map<string, string>();
  for (const path of paths) {
    const record = cachedCopy(path);
    if (record)
      for (const id of [
        ...record.folders.flatMap((folder) => folder.sessionIds),
        ...(record.order.loose ?? []),
        ...(record.order.pinned ?? []),
      ])
        owners.set(id, path);
    if (linked && isRemoteProjectPath(path))
      for (const row of cachedRemoteSessionSummaries(path)) owners.set(row.id, path);
  }
  const { aliases } = combinedLayout(paths);
  const changes = paths
    .flatMap((path) => {
      const belongs = (id: string) =>
        !linked || sameProjectPath(owners.get(id) ?? localHostSessionRow(id)?.cwd ?? cwd, path);
      if (!aliases.has(path)) {
        // Cached pins may appear in the drag list even when their peer is offline.
        const membership = (layout: SessionLayout) =>
          new Map(
            layout.folders.flatMap((item) =>
              item.sessionIds.filter(belongs).map((id) => [id, item.id] as const),
            ),
          );
        const previous = membership(before);
        const wanted = membership(next);
        if (
          previous.size !== wanted.size ||
          [...previous].some(([id, folder]) => wanted.get(id) !== folder)
        )
          throw new Error("Project Host unavailable");
        return [];
      }
      const own = new Map([...aliases.get(path)!].map(([id, combined]) => [combined, id]));
      const from = forCopy(before, own, belongs);
      const to = forCopy(next, own, belongs);
      // A folder present on one machine only needs a counterpart when a member moves into it.
      const existing = new Set(cachedCopy(path)!.folders.map((folder) => folder.id));
      const needed = new Set(
        to.folders
          .filter(
            (item) =>
              item.sessionIds.length ||
              existing.has(item.id) ||
              (sameProjectPath(path, cwd) && !before.folders.some((old) => old.id === item.id)),
          )
          .map((item) => item.id),
      );
      for (let depth = 0; depth < 4; depth++)
        for (const item of to.folders)
          if (needed.has(item.id) && item.parentId) needed.add(item.parentId);
      if (linked) {
        from.folders = from.folders.filter((item) => existing.has(item.id));
        to.folders = to.folders.filter((item) => needed.has(item.id));
      }
      return { path, edits: layoutEdits(from, to) };
    })
    .filter(({ edits }) => edits.length);
  const targets = await Promise.all(
    changes.map(async ({ path }) => {
      const target = await owner(path);
      const previous = cachedCopy(path);
      if (
        !target.supported ||
        target.projectId !== previous?.projectId ||
        target.environmentId !== previous.environmentId
      )
        throw new Error("Project owner changed");
      // Capabilities can be cached. Check all affected Hosts are reachable before any writes.
      if (changes.length > 1) await exchange(path, target);
      return target;
    }),
  );
  await Promise.all(
    changes.map(({ path, edits }, index) =>
      exchange(path, targets[index], { operationId, gesture: { kind: "edit", edits } }),
    ),
  );
}
