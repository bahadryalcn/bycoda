import type { WebSearchResponse } from "../../src/shared/model/host-contracts/web-research";
import { webAddressKey } from "../../src/shared/model/outboundAddresses";

const MAX_THREADS = 256;
const MAX_URLS = 512;

/**
 * Addresses that web.search returned, per conversation.
 * shortcut: in memory only, so a Host restart asks the owner again; persist it if that bothers them.
 */
export class WebSources {
  private readonly threads = new Map<string, Set<string>>();

  add(threadId: string, response: WebSearchResponse) {
    const urls = this.threads.get(threadId) ?? new Set<string>();
    this.threads.delete(threadId);
    this.threads.set(threadId, urls);
    for (const result of response.results ?? []) {
      const page = result.url.split("#", 1)[0]!;
      for (const url of new Set([webAddressKey(result.url), webAddressKey(page)])) {
        if (!url) continue;
        urls.delete(url);
        urls.add(url);
        if (urls.size > MAX_URLS) urls.delete(urls.values().next().value!);
      }
    }
    if (this.threads.size > MAX_THREADS) this.threads.delete(this.threads.keys().next().value!);
  }

  /** `url` is an address key, see `outboundAddresses`. */
  has(threadId: string, url: string) {
    return this.threads.get(threadId)?.has(url) ?? false;
  }

  clear() {
    this.threads.clear();
  }
}
