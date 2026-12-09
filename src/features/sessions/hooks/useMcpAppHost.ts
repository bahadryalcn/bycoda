import { useContext } from "react";
import { remoteRequest } from "../../connections/public/connections";
import { localHostRequest } from "../../connections/public/localHost";
import { InlineVisualHost } from "./useInlineVisualSource";

/**
 * Sends an MCP App request to the Host that owns the transcript: the remote machine of a remote
 * conversation, or this computer's Host. The Host checks the view against that conversation.
 */
export function useMcpAppHostRequest() {
  const route = useContext(InlineVisualHost);
  return <T>(method: string, params: Record<string, unknown>): Promise<T> =>
    route
      ? remoteRequest<T>(route.machineId, method, params, false, true, route.environmentId)
      : localHostRequest<T>(method, params, true);
}
