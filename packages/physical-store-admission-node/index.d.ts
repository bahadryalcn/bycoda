declare const writerBrand: unique symbol;
declare const closingBrand: unique symbol;
declare const closedBrand: unique symbol;
export interface WriterHandle {
  readonly [writerBrand]: true;
}
export interface ClosingHandle {
  readonly [closingBrand]: true;
}
export interface ClosedHandle {
  readonly [closedBrand]: true;
}
/** OS-derived file metadata only. Never SQLite attestation or permission. */
export interface FileIdentityData {
  nativeFormat: string;
  links: bigint;
}
/** JSON returned ONLY by the actual trusted SQLite function; not a reconstructible grant. */
export interface SqliteConnectionIdentityData {
  version: 1;
  physicalFileId: string;
  links: number;
}
export interface ReservationStatistics {
  processActive: number;
  ownerActive: number;
  maxProcess: number;
  maxOwner: number;
}
/** Read-only diagnostic row. Carries no handle, slot or release authority. */
export interface ReservationInfo {
  kind: "writer" | "closing" | "closed";
  nativeFormat: string;
  ageMs: number;
}
export interface BoundStore {
  identity(): FileIdentityData;
  tryWriter(): WriterHandle | null;
  tryBeginClose(): ClosingHandle | null;
  /** Busy returns null. Every error retains the SAME original Closing handle. */
  tryUpgrade(closing: ClosingHandle): ClosedHandle | null;
  /** Private adapter must call only after actual terminal/EXIT, never public timeout/GC. */
  releaseWriter(writer: WriterHandle): void;
  releaseClosing(closing: ClosingHandle): void;
  releaseClosed(closed: ClosedHandle): void;
}
export interface PhysicalRegistry {
  bindFile(existingPath: string): BoundStore;
  statistics(): ReservationStatistics;
  /** This owner's live reservations, oldest first. Lists only; never releases. */
  listReservations(): ReservationInfo[];
}
export interface PhysicalStoreAdmission {
  mechanicalAbiVersion(): 2;
  windowsListeners?(): { pid: number; address: string; port: number }[];
  /** Ends a tree the Host started. It signals only processes whose start time it verified. */
  windowsTerminateTree?(request: {
    roots: { pid: number; startedAt: string }[];
    tree: boolean;
    force: boolean;
    graceMs: number;
  }): Promise<{
    ports?: number[] | null;
    stopped: { pid: number; startedAt: string }[];
    alive: { pid: number; startedAt: string }[];
  }>;
  /** Other processes on the console Windows created for this one, also when their parent is gone. */
  windowsConsoleMembers?(root: {
    pid: number;
    startedAt: string;
  }): Promise<{ pid: number; startedAt: string }[]>;
  windowsProcessBirths?(
    pids: number[],
  ): { pid: number; state: "alive" | "missing" | "unknown"; startedAt?: string | null }[];
  /** Optional additive capability; absent on older artifacts. */
  renameNoReplace?(from: string, to: string): void;
  guardedMove?(
    from: string,
    to: string,
  ): Promise<{
    path: string;
    recoveryPath: string;
    receiptPath: string;
    /** False after a clean move; absent on older artifacts, which always kept the recovery copy. */
    recoveryRetained?: boolean;
    warning?: string | null;
  }>;
  openRegistry(protectedRoot: string): PhysicalRegistry;
  /** Shared Core location derivation only; caller establishes canonical provenance. */
  registryRootForDatabase(canonicalAbsDbPath: string): string;
  sqliteExtensionEntryPoint(): "sqlite3_bycodaphysical_init";
  /** Current implementation supports actual connection attestation on Windows only. */
  connectionAttestationSupported(): boolean;
}
export function loadPhysicalStoreAdmission(
  explicitAbsoluteNodeArtifact: string,
): PhysicalStoreAdmission;
