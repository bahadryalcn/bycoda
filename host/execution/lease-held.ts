import { RUN_LEASE_HELD } from "../../src/features/sync/model/runLease";

/** A shared-queue lease or an in-flight writer blocks the request. Nothing was sent. */
export class LeaseHeldError extends Error {
  readonly code = RUN_LEASE_HELD;
  readonly holder: string;
  constructor(holder: string, detail = "This session is busy on the Host. Wait for it to finish.") {
    super(`${RUN_LEASE_HELD}: ${detail}`);
    this.holder = holder;
    this.name = "LeaseHeldError";
  }
}
