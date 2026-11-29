import { getAllWindows, getCurrentWindow } from "@tauri-apps/api/window";
import {
  durableClientStore,
  type DurableClientStore,
  type DurableVersion,
} from "./durableClientStore";

const LEDGER_SCOPE = "attachment-ownership.v2";

/** Nonsecret, durable claim/release intent. Bytes and credentials never enter this ledger. */
export const ATTACHMENT_OWNERSHIP_CAPABILITY = "attachments.ownership.v1";
export type AttachmentOwnershipRequest = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;
type Release = { id: string; claimId?: string };
type Ledger = {
  held: string[];
  sources: Record<string, string[]>;
  releases: Release[];
  claims: Record<string, string>;
  cacheGeneration?: string;
};

/** Work shared by every instance over one ledger key, so a reopened scope never runs beside an old one. */
type Lane = { serial: Promise<unknown>; pending: number; activeSources: Set<string> };
const lanes = new Map<string, Lane>();
function laneFor(key: string): Lane {
  let lane = lanes.get(key);
  if (!lane) {
    lane = { serial: Promise.resolve(), pending: 0, activeSources: new Set() };
    lanes.set(key, lane);
  }
  return lane;
}
/** Forgets a lane once nothing is queued or uploading on it; the ledger itself stays in storage. */
function settleLane(key: string): void {
  const lane = lanes.get(key);
  if (lane && !lane.pending && !lane.activeSources.size) lanes.delete(key);
}
function isEmptyLedger(ledger: Ledger): boolean {
  return (
    !ledger.held?.length &&
    !ledger.releases?.length &&
    !Object.keys(ledger.claims ?? {}).length &&
    Object.values(ledger.sources ?? {}).every((ids) => !ids.length)
  );
}

/** Validates a stored ledger; an unreadable one throws so nothing is released from it. */
function readLedger(value: Ledger | undefined): Ledger {
  const state: Ledger = value
    ? { ...value, claims: value.claims ?? {} }
    : { held: [], sources: {}, releases: [], claims: {} };
  if (
    !Array.isArray(state.held) ||
    !state.held.every((id) => typeof id === "string") ||
    !Array.isArray(state.releases) ||
    !state.releases.every(
      (entry) =>
        entry &&
        typeof entry.id === "string" &&
        (entry.claimId === undefined || typeof entry.claimId === "string"),
    ) ||
    !state.sources ||
    typeof state.sources !== "object" ||
    !Object.values(state.sources).every(
      (ids) => Array.isArray(ids) && ids.every((id) => typeof id === "string"),
    ) ||
    !Object.values(state.claims).every((id) => typeof id === "string")
  )
    throw new Error("Could not read attachment ownership ledger");
  return state;
}
/** Ledger keys are `JSON.stringify([scope, ownerId])`; this prefix matches every owner of one scope. */
function scopePrefix(scope: string): string {
  return `${JSON.stringify([scope]).slice(0, -1)},`;
}
/** Ledgers of every owner in one scope; the owner id is the second element of the key tuple. */
async function listLedgers(
  store: DurableClientStore,
  scope: string,
): Promise<Array<{ ownerId: string; ledger: Ledger }>> {
  return (await store.list<Ledger>(scopePrefix(scope))).map((entry) => ({
    ownerId: (JSON.parse(entry.key) as [string, string])[1],
    ledger: readLedger(entry.value),
  }));
}

export class AttachmentOwnership {
  private state: Ledger = { held: [], sources: {}, releases: [], claims: {} };
  private version: DurableVersion | undefined;
  /** Used only when the durable store cannot supply a queue generation. */
  private fallbackGeneration: string | undefined;
  private readonly key: string;
  beginJob(source: string): void {
    laneFor(this.key).activeSources.add(source);
  }
  finishJob(source: string): void {
    laneFor(this.key).activeSources.delete(source);
    settleLane(this.key);
  }
  /** Reads the stored ledger without touching this instance's working state. */
  private async readStored(): Promise<{ ledger: Ledger; version: DurableVersion | undefined }> {
    const entry = await this.store.read<Ledger>(this.key);
    return { ledger: readLedger(entry?.value), version: entry?.version };
  }
  async sourceNames(): Promise<string[]> {
    return Object.keys((await this.readStored()).ledger.sources);
  }
  /** Every id the named sources reference in the stored ledger. */
  async sourceIds(matches: (source: string) => boolean): Promise<Set<string>> {
    return new Set(
      Object.entries((await this.readStored()).ledger.sources).flatMap(([source, ids]) =>
        matches(source) ? ids : [],
      ),
    );
  }
  constructor(
    readonly ownerId: string,
    scope: string,
    private readonly request: AttachmentOwnershipRequest,
    private readonly store: DurableClientStore = durableClientStore(LEDGER_SCOPE),
    /** Called after an operation settles when this ledger is empty and no work uses it. */
    private readonly onIdle?: (ownership: AttachmentOwnership) => void,
  ) {
    this.key = JSON.stringify([scope, ownerId]);
  }
  /** Another instance over the same key may have written since this one last read. */
  private async refresh(): Promise<void> {
    const { ledger, version } = await this.readStored();
    this.state = ledger;
    this.version = version;
  }
  private async save(next: Ledger): Promise<void> {
    // Persist first: a failed durable write (including a conflict) throws before any host
    // release is sent. An empty ledger deletes its key instead of lingering.
    const empty = isEmptyLedger(next);
    if (!empty || this.version !== undefined)
      this.version = await this.store.write(this.key, empty ? null : next, this.version);
    this.state = next;
    // A persisted generation supersedes the in-memory one.
    if (next.cacheGeneration === this.fallbackGeneration) this.fallbackGeneration = undefined;
  }
  private ordered<T>(operation: () => Promise<T>): Promise<T> {
    const lane = laneFor(this.key);
    lane.pending++;
    const work = lane.serial
      .catch(() => {})
      .then(async () => {
        await this.refresh();
        return operation();
      });
    lane.serial = work;
    return work.finally(() => {
      lane.pending--;
      settleLane(this.key);
      if (!lanes.has(this.key) && isEmptyLedger(this.state)) this.onIdle?.(this);
    });
  }
  /** Adds a durable reference without declaring any older reference removed. */
  retain(source: string, ids: string[]): Promise<void> {
    return this.ordered(async () => {
      await this.save({
        ...this.state,
        sources: {
          ...this.state.sources,
          [source]: [...new Set([...(this.state.sources[source] ?? []), ...ids])],
        },
      });
    });
  }
  acquire(source: string, ids: string[]): Promise<void> {
    return this.ordered(async () => {
      const unique = [...new Set(ids)];
      if (!unique.length) return;
      const claims = { ...this.state.claims };
      const nonce = crypto.randomUUID();
      for (const id of unique)
        if (
          !claims[id] ||
          this.state.releases.some((release) => release.id === id && release.claimId === claims[id])
        )
          claims[id] = nonce;
      await this.save({
        ...this.state,
        held: [...new Set([...this.state.held, ...unique])],
        sources: {
          ...this.state.sources,
          [source]: [...new Set([...(this.state.sources[source] ?? []), ...unique])],
        },
        claims,
      });
      for (const claimId of new Set(unique.map((id) => claims[id]))) {
        const ids = unique.filter((id) => claims[id] === claimId);
        for (let index = 0; index < ids.length; index += 20)
          await this.request("attachments.claim", {
            ownerId: this.ownerId,
            claimId,
            ids: ids.slice(index, index + 20),
          });
      }
    });
  }
  /** Caller must establish durable removal or an acknowledged server handoff first. */
  replaceDurable(source: string, ids: string[]): Promise<void> {
    return this.reconcile(() => ({ ...this.state.sources, [source]: [...new Set(ids)] }));
  }
  /** Full, authoritative durable inventory; active uploads protect unsaved references. */
  reconcileDurable(sources: Record<string, string[]>): Promise<void> {
    return this.reconcile(
      () => ({
        ...sources,
        ...Object.fromEntries(
          [...laneFor(this.key).activeSources].map((source) => [
            source,
            this.state.sources[source] ?? [],
          ]),
        ),
      }),
      true,
    );
  }
  private reconcile(
    readSources: () => Record<string, string[]>,
    repairHost = false,
  ): Promise<void> {
    return this.ordered(async () => {
      const sources = Object.fromEntries(
        Object.entries(readSources()).filter(([, ids]) => ids.length > 0),
      );
      const referenced = new Set(Object.values(sources).flat());
      const releases = [...this.state.releases];
      if (repairHost) {
        const claims = { ...this.state.claims };
        const nonce = crypto.randomUUID();
        for (const id of referenced)
          if (
            !claims[id] ||
            releases.some((entry) => entry.id === id && entry.claimId === claims[id])
          )
            claims[id] = nonce;
        await this.save({
          ...this.state,
          sources,
          claims,
          held: [...new Set([...this.state.held, ...referenced])],
        });
        for (const claimId of new Set([...referenced].map((id) => claims[id]))) {
          const ids = [...referenced].filter((id) => claims[id] === claimId);
          for (let index = 0; index < ids.length; index += 20)
            await this.request("attachments.claim", {
              ownerId: this.ownerId,
              claimId,
              ids: ids.slice(index, index + 20),
            });
        }
        for (const entry of await hostClaims(this.request, this.ownerId))
          if (
            (!referenced.has(entry.id) || claims[entry.id] !== entry.claimId) &&
            !releases.some((old) => old.id === entry.id && old.claimId === entry.claimId)
          )
            releases.push(entry);
      }
      for (const id of this.state.held.filter((id) => !referenced.has(id))) {
        const claimId = this.state.claims[id];
        if (!releases.some((entry) => entry.id === id && entry.claimId === claimId))
          releases.push({ id, claimId });
      }
      await this.save({ ...this.state, sources, releases });
      await this.drain();
    });
  }
  retry(): Promise<void> {
    return this.ordered(() => this.drain());
  }
  async claimId(id: string): Promise<string | undefined> {
    return (await this.readStored()).ledger.claims[id];
  }
  /**
   * Deliberately outside the ordered lane: a rotation must not wait behind a delayed release.
   * A failed durable read or write still returns an in-memory generation. Over-holding is the
   * safe direction; the next reconcileDurable repairs a claim the ledger never recorded.
   */
  async cacheClaimId(): Promise<string> {
    try {
      const { ledger, version } = await this.readStored();
      if (
        ledger.cacheGeneration &&
        !ledger.releases.some((entry) => entry.claimId === ledger.cacheGeneration)
      ) {
        this.fallbackGeneration = undefined;
        return ledger.cacheGeneration;
      }
      if (version === undefined) {
        // No row yet: an attachment-free queue must not create one. The Host holds nothing under
        // this generation until adoptClaimed persists it with its ids; if that save fails, the
        // next reconcileDurable repairs the unrecorded claim from the Host inventory.
        this.fallbackGeneration ??= crypto.randomUUID();
        return this.fallbackGeneration;
      }
      const next = { ...ledger, cacheGeneration: this.fallbackGeneration ?? crypto.randomUUID() };
      const written = await this.store.write(this.key, next, version);
      this.fallbackGeneration = undefined;
      // Share the write with an in-flight operation only when it was working from this version.
      if (this.version === version) {
        this.state = next;
        this.version = written;
      }
      return next.cacheGeneration;
    } catch {
      this.fallbackGeneration ??= crypto.randomUUID();
      return this.fallbackGeneration;
    }
  }
  /** A queue.get response has already atomically claimed these bytes on the host. */
  adoptClaimed(source: string, ids: string[], claimId: string): Promise<void> {
    return this.ordered(async () => {
      // Nothing to record for an attachment-free queue snapshot without a ledger row.
      if (!ids.length && this.version === undefined) return;
      const claims = { ...this.state.claims };
      const releases = [...this.state.releases];
      for (const id of ids) {
        if (
          claims[id] &&
          claims[id] !== claimId &&
          !releases.some((entry) => entry.id === id && entry.claimId === claims[id])
        )
          releases.push({ id, claimId: claims[id] });
        claims[id] = claimId;
      }
      await this.save({
        ...this.state,
        cacheGeneration: claimId,
        claims,
        releases,
        held: [...new Set([...this.state.held, ...ids])],
        sources: { ...this.state.sources, [source]: [...new Set(ids)] },
      });
    });
  }
  private async drain() {
    const referenced = new Set(Object.values(this.state.sources).flat());
    const eligible = (release: Release) =>
      !referenced.has(release.id) || this.state.claims[release.id] !== release.claimId;
    const first = this.state.releases.find(eligible);
    const claimId = first?.claimId;
    const ids = this.state.releases
      .filter((entry) => eligible(entry) && entry.claimId === claimId)
      .slice(0, 20)
      .map((entry) => entry.id);
    if (!ids.length) return;
    await this.request("attachments.release", { ownerId: this.ownerId, claimId, ids });
    const claims = { ...this.state.claims };
    for (const id of ids) if (claims[id] === claimId) delete claims[id];
    await this.save({
      ...this.state,
      releases: this.state.releases.filter(
        (entry) => entry.claimId !== claimId || !ids.includes(entry.id),
      ),
      claims,
      held: this.state.held.filter((id) => !ids.includes(id) || this.state.claims[id] !== claimId),
    });
    await this.drain();
  }
}

/** Every claim the Host holds for one owner, across pages; a malformed page throws. */
async function hostClaims(
  request: AttachmentOwnershipRequest,
  ownerId: string,
): Promise<Release[]> {
  const claims: Release[] = [];
  let after: Release | undefined;
  const cursors = new Set<string>();
  do {
    const response = (await request("attachments.claims", {
      ownerId,
      ...(after ? { after } : {}),
    })) as { claims: Release[]; next?: Release };
    if (
      !response ||
      !Array.isArray(response.claims) ||
      response.claims.length > 200 ||
      response.claims.some(
        (entry) => !entry || typeof entry.id !== "string" || typeof entry.claimId !== "string",
      )
    )
      throw new Error("Invalid attachment claim inventory");
    claims.push(...response.claims);
    after = response.next;
    if (after) {
      const cursor = JSON.stringify(after);
      if (
        typeof after.id !== "string" ||
        typeof after.claimId !== "string" ||
        cursors.has(cursor) ||
        !response.claims.length
      )
        throw new Error("Invalid attachment claim inventory cursor");
      cursors.add(cursor);
    }
  } while (after);
  return claims;
}

const scopes = new Map<string, AttachmentOwnership>();
let realm: string | undefined;
export function attachmentOwnerId(kind: string, id: string): string {
  try {
    const label = getCurrentWindow().label;
    if (label) return JSON.stringify([kind, id, label]);
  } catch {
    /* Browser fixtures use an isolated realm. */
  }
  if (!realm) {
    const key = "bycoda:attachment-owner-realm:v1";
    realm = sessionStorage.getItem(key) ?? crypto.randomUUID();
    sessionStorage.setItem(key, realm);
  }
  return JSON.stringify([kind, id, realm]);
}
export function attachmentOwnershipScope(
  machineId: string,
  environmentId: string,
  ownerId: string,
  request: AttachmentOwnershipRequest,
  store: DurableClientStore = durableClientStore(LEDGER_SCOPE),
): AttachmentOwnership {
  const key = JSON.stringify([machineId, environmentId, ownerId]);
  let scope = scopes.get(key);
  if (!scope) {
    scope = new AttachmentOwnership(
      ownerId,
      JSON.stringify([machineId, environmentId]),
      request,
      store,
      // Idle and empty: drop the cached instance; the next caller reloads the ledger.
      (idle) => {
        if (scopes.get(key) === idle) scopes.delete(key);
      },
    );
    scopes.set(key, scope);
  }
  return scope;
}

/** Retry only durable release intents, including ledgers from a previous app run. */
export async function retryAttachmentOwnershipReleases(
  machineId: string,
  environmentId: string,
  request: AttachmentOwnershipRequest,
  store: DurableClientStore = durableClientStore(LEDGER_SCOPE),
): Promise<void> {
  const currentLabel = getCurrentWindow().label;
  const live = new Set((await getAllWindows()).map((window) => window.label));
  const scope = JSON.stringify([machineId, environmentId]);
  for (const entry of await store.list<Ledger>(scopePrefix(scope))) {
    const ownerId = (JSON.parse(entry.key) as [string, string])[1];
    const [, , label] = JSON.parse(ownerId) as string[];
    if (live.has(label) && label !== currentLabel) continue;
    await attachmentOwnershipScope(machineId, environmentId, ownerId, request, store).retry();
  }
}

export async function retireClosedAttachmentOwners(
  machineId: string,
  environmentId: string,
  current: AttachmentOwnership,
  sources: Record<string, string[]>,
  request: AttachmentOwnershipRequest,
  store: DurableClientStore = durableClientStore(LEDGER_SCOPE),
): Promise<boolean> {
  const [kind, logical] = JSON.parse(current.ownerId) as string[];
  const live = new Set((await getAllWindows()).map((window) => window.label));
  const retiring: string[] = [];
  /** Ids the retiring owners claim, locally or on the Host; only these lose a claim. */
  const retiringIds = new Set<string>();
  // An unreadable ledger throws here, before anything is released.
  for (const { ownerId, ledger } of await listLedgers(
    store,
    JSON.stringify([machineId, environmentId]),
  )) {
    if (ownerId === current.ownerId) continue;
    const [storedKind, storedLogical, label] = JSON.parse(ownerId) as string[];
    if (storedKind !== kind || storedLogical !== logical || live.has(label)) continue;
    for (const id of [
      ...ledger.held,
      ...Object.values(ledger.sources).flat(),
      ...Object.keys(ledger.claims),
    ])
      retiringIds.add(id);
    retiring.push(ownerId);
  }
  if (!retiring.length) return false;
  // Releasing a retiring owner drops every claim the Host holds for it, including ones its
  // ledger never recorded (a save that failed after the Host claimed).
  for (const ownerId of retiring)
    for (const claim of await hostClaims(request, ownerId)) retiringIds.add(claim.id);
  // Adopting every global reference made each queue ledger a copy of all drafts.
  for (const [source, ids] of Object.entries(sources)) {
    const held = ids.filter((id) => retiringIds.has(id));
    if (held.length) await current.acquire(source, held);
  }
  // Each retiring ledger is emptied by the release; saving it empty CAS-deletes its key.
  for (const ownerId of retiring)
    await attachmentOwnershipScope(
      machineId,
      environmentId,
      ownerId,
      request,
      store,
    ).reconcileDurable({});
  return true;
}

export async function attachmentOwnershipSourceNames(
  machineId: string,
  environmentId: string,
  ownerId: string,
  store: DurableClientStore = durableClientStore(LEDGER_SCOPE),
): Promise<string[]> {
  const [kind, logical] = JSON.parse(ownerId) as string[];
  const names = new Set<string>();
  for (const { ownerId: storedOwner, ledger } of await listLedgers(
    store,
    JSON.stringify([machineId, environmentId]),
  )) {
    const [storedKind, storedLogical] = JSON.parse(storedOwner) as string[];
    if (storedKind !== kind || storedLogical !== logical) continue;
    for (const source of Object.keys(ledger.sources)) names.add(source);
  }
  return [...names];
}
