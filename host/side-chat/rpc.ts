import { SIDE_THREADS_RPC } from "../../src/shared/model/host-contracts/side-threads";
import { assertDomainAuthority, HostDomainAuthorizationError } from "../domains/context";
import type { HostDomainContext } from "../domains/context";
import type { SideThreads } from "./side-threads";

/** Both transports, the WebSocket registry and the owner HTTP RPC, call these. */
export async function readSideThreads(
  sideThreads: SideThreads,
  params: unknown,
  context: HostDomainContext,
) {
  return sideThreads.read(
    SIDE_THREADS_RPC["sessions.sideThreads.read"].params.parse(params),
    () => assertDomainAuthority(context),
    () => context.signal?.aborted === true,
  );
}

export async function changeSideThreads(
  sideThreads: SideThreads,
  params: unknown,
  context: HostDomainContext,
) {
  const change = SIDE_THREADS_RPC["sessions.sideThreads.change"].params.parse(params);
  // The run outlives this request and checks the device again before the provider starts, so it
  // must not depend on the request's own signal.
  return sideThreads.change(change, async () => {
    if (!(await context.authorized())) throw new HostDomainAuthorizationError();
  });
}
