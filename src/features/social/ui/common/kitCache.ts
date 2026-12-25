import type { QueryClient } from "@tanstack/react-query";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";

/**
 * Re-reads the publishing kit after a write, for every screen that shows it: records refer to each
 * other (deleting a signature changes sets and feeds). Picture previews stay: an upload never changes.
 */
export function invalidateKit(cache: QueryClient, client: SocialClient): void {
  const prefix = [...socialQueryScope(client), "kit"];
  void cache
    .invalidateQueries({
      queryKey: prefix,
      predicate: (query) => query.queryKey[prefix.length] !== "media-preview",
    })
    // Each query shows its own read failure.
    .catch(() => undefined);
}
