import { hostSessionBinding } from "../../connections/public/sessionExecutionBinding";

export type NativePinAuthority = {
  environmentId: string;
  generation: number;
  phase: string;
  minWriterProtocol: number;
};
export type PinReceipt = {
  state: "current" | "applied" | "superseded" | "refused";
  version: number;
  pinned: boolean | null;
  authority?: NativePinAuthority | null;
};
export type PinAttempt = PinReceipt | { state: "unknown"; operationId: string };
export type PinTarget = {
  kind: "host";
  sessionId: string;
  machineId: string;
  environmentId?: string;
  projectId: string;
  authorityGeneration?: number;
};

export function samePinTarget(left: PinTarget, right: PinTarget): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.machineId === right.machineId &&
    left.environmentId === right.environmentId &&
    left.projectId === right.projectId &&
    left.authorityGeneration === right.authorityGeneration
  );
}

export async function resolvePinTarget(sessionId: string, _cwd: string): Promise<PinTarget> {
  const owner = hostSessionBinding({ id: sessionId });
  if (!owner) throw new Error("The pin owner is unavailable.");
  if (!owner.created)
    throw new Error("Verify the pending conversation creation before changing its pin.");
  return {
    kind: "host",
    sessionId: owner.sessionId,
    machineId: owner.machineId,
    environmentId: owner.environmentId,
    projectId: owner.projectId,
    ...(owner.authorityGeneration === null
      ? {}
      : { authorityGeneration: owner.authorityGeneration }),
  };
}

async function host(target: PinTarget) {
  const { sessionAccessForMachine } = await import("../../connections/public/connections");
  return sessionAccessForMachine(target.machineId, false, true, target.environmentId);
}

export async function pinState(target: PinTarget): Promise<PinReceipt> {
  return (await host(target)).pinState(
    target.sessionId,
    target.projectId,
    target.authorityGeneration,
  );
}

export async function pinReceipt(
  target: PinTarget,
  operationId: string,
): Promise<PinReceipt | null> {
  return (await host(target)).pinReceipt(target.sessionId, target.projectId, operationId);
}

export async function pinAttempt(
  target: PinTarget,
  operationId: string,
  desiredPinned: boolean,
  expectedVersion: number,
  _expectedAuthority?: NativePinAuthority | null,
): Promise<PinAttempt> {
  try {
    return await (
      await host(target)
    ).pinApply(
      target.sessionId,
      target.projectId,
      operationId,
      desiredPinned,
      expectedVersion,
      target.authorityGeneration,
    );
  } catch {
    try {
      return (await pinReceipt(target, operationId)) ?? { state: "unknown", operationId };
    } catch {
      return { state: "unknown", operationId };
    }
  }
}
