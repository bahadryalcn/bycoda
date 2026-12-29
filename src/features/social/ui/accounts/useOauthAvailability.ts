import { useQuery } from "@tanstack/react-query";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";

/** Which platforms' official sign-in is set up on this computer. Undefined while it is unknown. */
export function useOauthAvailability(client: SocialClient) {
  return useQuery({
    queryKey: [...socialQueryScope(client), "oauth-availability"],
    queryFn: () => client.oauthAvailability(),
    retry: false,
  }).data;
}
