import type { BrowserProfileStorage } from "../browser-profiles";
import type { EmbeddedEvent, EmbeddedLink } from "./embedded-link";

const originOf = (value: unknown) => {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url && url.origin !== "null" ? url.origin : undefined;
};

/**
 * Gives a blank private page saved sign-ins before its first navigation.
 *
 * Local storage can only be written from a document of its origin, so one script per origin waits
 * for that document and is removed once it ran: signing out later must stay signed out.
 * Returns the listener for the page's events, or undefined when nothing waits.
 */
export async function seedEmbeddedPage(
  link: EmbeddedLink,
  storage: BrowserProfileStorage,
): Promise<((event: EmbeddedEvent) => void) | undefined> {
  const { sessionId } = await link.call<{ sessionId: string }>("Target.attachToTarget", {
    targetId: link.page.targetId,
    flatten: true,
  });
  const detach = () =>
    link.forward({ method: "Target.detachFromTarget", params: { sessionId } }, () => {});
  try {
    if (storage.cookies.length)
      // The Storage command of the same name fills another store than a private page reads.
      await link.call("Network.setCookies", { cookies: storage.cookies.map(cookie) }, sessionId);
    const waiting = new Map<string, string>();
    for (const { origin, localStorage } of storage.origins) {
      if (!localStorage.length) continue;
      const source = `if (location.origin === ${JSON.stringify(origin)}) try { for (const { name, value } of ${JSON.stringify(localStorage)}) localStorage.setItem(name, value); } catch {}`;
      const { identifier } = await link.call<{ identifier: string }>(
        "Page.addScriptToEvaluateOnNewDocument",
        { source },
        sessionId,
      );
      waiting.set(origin, identifier);
    }
    if (!waiting.size) {
      detach();
      return undefined;
    }
    await link.call("Page.enable", {}, sessionId);
    return (event) => {
      if (event.sessionId !== sessionId || event.method !== "Page.frameNavigated") return;
      const origin = originOf((event.params as { frame?: { url?: unknown } })?.frame?.url);
      const identifier = origin && waiting.get(origin);
      if (!origin || !identifier) return;
      waiting.delete(origin);
      if (waiting.size)
        link.forward(
          {
            method: "Page.removeScriptToEvaluateOnNewDocument",
            params: { identifier },
            sessionId,
          },
          () => {},
        );
      // Detaching removes every script this session added.
      else detach();
    };
  } catch (error) {
    detach();
    throw error;
  }
}

/** Saved cookies use -1 for "session"; DevTools expects no expiry then. */
function cookie({ expires, partitionKey, ...rest }: BrowserProfileStorage["cookies"][number]) {
  return {
    ...rest,
    ...(expires > 0 ? { expires } : {}),
    ...(partitionKey
      ? { partitionKey: { topLevelSite: partitionKey, hasCrossSiteAncestor: false } }
      : {}),
  };
}
