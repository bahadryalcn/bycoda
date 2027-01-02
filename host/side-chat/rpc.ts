import { SIDE_CHAT_RPC } from "../../src/shared/model/host-contracts/side-chat";
import { SIDE_THREADS_RPC } from "../../src/shared/model/host-contracts/side-threads";
import { assertDomainAuthority, HostDomainAuthorizationError } from "../domains/context";
import type { HostDomainContext } from "../domains/context";
import type { SideThreads } from "./side-threads";

/**
 * A run outlives its request and checks the device again before the provider starts, so it must
 * not depend on the request's own signal.
 */
const authorizeRun = (context: HostDomainContext) => async () => {
  if (!(await context.authorized())) throw new HostDomainAuthorizationError();
};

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
  if ("modelSettings" in change && Object.keys(change.modelSettings ?? {}).length > 64)
    throw new Error("Too many model settings");
  return sideThreads.change(change, authorizeRun(context));
}

export async function askPhoneSideQuestion(
  sideThreads: SideThreads,
  params: unknown,
  context: HostDomainContext,
) {
  await assertDomainAuthority(context);
  return sideThreads.phone.ask(SIDE_CHAT_RPC["sessions.sideQuestion"].params.parse(params), {
    id: context.principalId,
    authorize: authorizeRun(context),
  });
}

export async function suggestPhoneMessage(
  sideThreads: SideThreads,
  params: unknown,
  context: HostDomainContext,
) {
  await assertDomainAuthority(context);
  return sideThreads.suggestions.suggest(
    SIDE_CHAT_RPC["sessions.messageSuggestion"].params.parse(params),
    authorizeRun(context),
  );
}
