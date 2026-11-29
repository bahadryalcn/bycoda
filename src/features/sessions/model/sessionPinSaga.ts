import type { NativePinAuthority, PinReceipt, PinTarget } from "../data/sessionPinReceipts";
import type { OrganizationOperation } from "./sessionOrganizationOperations";
import type { SessionOrganizationResult } from "./sessionOrganizationStore";

export type PinSagaStep = {
  viewSessionId: string;
  viewCwd: string;
  viewKind: "local" | "remote";
  target: PinTarget;
  operationId: string;
  desiredPinned: boolean;
  expectedVersion: number;
  expectedAuthority?: NativePinAuthority | null;
  previousPinned: boolean;
  state: "not-started" | "pending" | "applied" | "superseded" | "refused";
  receipt?: PinReceipt;
  attempts?: Array<{ operationId: string; receipt: PinReceipt }>;
};
export type PinSaga = {
  id: string;
  organizationId: string;
  organization: OrganizationOperation | null;
  steps: PinSagaStep[];
  state: "prepared" | "pins-applied" | "applied" | "partial" | "accepted";
};
export type PinSagaResult =
  | { state: "applied"; saga: PinSaga; organization?: SessionOrganizationResult }
  | {
      state: "partial" | "conflict" | "unknown" | "applied-unavailable";
      saga: PinSaga;
      operationId?: string;
    };

const UNAVAILABLE = "Pin changes are applied by the Host directly; no pin saga is recorded.";

/** The Host applies each pin on its own, so no saga is ever retained. */
export async function listPinSagas(): Promise<PinSaga[]> {
  return [];
}

export async function acknowledgePartialPinSaga(
  _id: string,
): Promise<"applied" | "conflict" | "unknown"> {
  throw new Error(UNAVAILABLE);
}

export async function preparePinSaga(_saga: PinSaga): Promise<"applied" | "conflict" | "unknown"> {
  throw new Error(UNAVAILABLE);
}

export async function resumePinSaga(_id: string): Promise<PinSagaResult> {
  throw new Error(UNAVAILABLE);
}
