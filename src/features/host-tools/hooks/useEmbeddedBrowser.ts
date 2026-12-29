import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { listenWindowAsync } from "../../../platform/tauri/listenWindow";

export type EmbeddedBrowserPage = {
  id: string;
  /** An agent can act on this same page (the desktop's DevTools connection to it). */
  agent: boolean;
};

type Opened = EmbeddedBrowserPage & { address: string; reused: boolean };

/** macOS keeps the person's page outside `browser.status`, so the window remembers it. */
const remembered = new Map<string, string>();
/** Requested addresses already opened, so showing a panel again never reloads its page. */
const requested = new Set<string>();

/**
 * The native page of one Browser panel. Leaving the panel only hides it: the page stays alive for
 * the agent and the person's return, and opening the same scope again returns it.
 */
export function useEmbeddedBrowser({
  key,
  scope,
  onAddress,
  onBlocked,
  onLoadFailed,
  onCrashed,
  onClosed,
}: {
  /** Identifies the panel's scope within this window. */
  key: string;
  /** The Host, project and conversation the native page belongs to. */
  scope: () => Promise<object>;
  /** The page moved; `previous` is the address this hook last reported. */
  onAddress: (address: string, previous: string) => void;
  onBlocked: (reason: "address" | "download") => void;
  onLoadFailed: () => void;
  onCrashed: () => void;
  onClosed: (reason: string) => void;
}) {
  const [page, setPage] = useState<EmbeddedBrowserPage>();
  const [title, setTitle] = useState("");
  const current = useRef<string>(undefined);
  const address = useRef("");
  const failed = useRef(false);
  const latest = useRef({ scope, onAddress, onBlocked, onLoadFailed, onCrashed, onClosed });
  latest.current = { scope, onAddress, onBlocked, onLoadFailed, onCrashed, onClosed };
  const listening = useRef<Promise<unknown>>(undefined);
  const stops = useRef<(() => void)[]>([]);
  const disposed = useRef(false);

  const moved = (next: string) => {
    const previous = address.current;
    address.current = next;
    failed.current = false;
    if (remembered.has(key)) remembered.set(key, next);
    latest.current.onAddress(next, previous);
  };
  const forget = () => {
    current.current = undefined;
    setPage(undefined);
    setTitle("");
  };
  /** Listeners start with the first page, so a panel that only streams holds none. */
  const listen = () =>
    (listening.current ??= Promise.all(
      (
        [
          ["url", (value) => moved(String(value))],
          ["title", (value) => setTitle(String(value))],
          ["blocked", (value) => latest.current.onBlocked((value as { reason: "address" }).reason)],
          [
            "failed",
            () => {
              failed.current = true;
              latest.current.onLoadFailed();
            },
          ],
          [
            "crashed",
            () => {
              failed.current = false;
              latest.current.onCrashed();
            },
          ],
          [
            "closed",
            (value) => {
              remembered.delete(key);
              forget();
              latest.current.onClosed(String(value));
            },
          ],
        ] as [string, (value: unknown) => void][]
      ).map(async ([name, handle]) => {
        const stop = await listenWindowAsync<[string, unknown]>(
          `embedded-browser-${name}`,
          ({ payload }) => {
            if (!disposed.current && payload[0] === current.current) handle(payload[1]);
          },
        );
        if (disposed.current) stop();
        else stops.current.push(stop);
      }),
    ));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- owns the native window listeners of this panel
  useEffect(() => {
    // Reason: listeners added after the first page must end with the panel.
    disposed.current = false;
    const owned = stops.current;
    return () => {
      disposed.current = true;
      for (const stop of owned.splice(0)) stop();
      listening.current = undefined;
    };
  }, []);

  const navigate = async (next: string) => {
    await invoke("embedded_browser_navigate", { id: current.current, address: next });
    moved(next);
  };
  return {
    page,
    title,
    address: () => address.current,
    /** The address of this window's native page for the scope, if it has one. */
    remembered: () => remembered.get(key),
    /**
     * Shows the scope's native page, creating it at `next`. A page that is still alive is kept as
     * it is, unless `next` is a request it has not seen. False when the desktop cannot show it,
     * and the caller then uses the Host stream. `intent` navigates a page that is still alive:
     * "always" for an address the person just entered, "once" for one the panel was opened with.
     */
    async open(next: string, intent?: "once" | "always") {
      let opened: Opened;
      const asked = JSON.stringify([key, next]);
      try {
        await listen();
        const id = crypto.randomUUID();
        current.current = id;
        opened = await invoke<Opened>("embedded_browser_open", {
          id,
          address: next,
          scope: await latest.current.scope(),
        });
        if (!opened?.id) throw new Error("No native page");
      } catch {
        forget();
        return false;
      }
      if (disposed.current) return { agent: false, reused: true };
      current.current = opened.id;
      // A page an agent shares is known to the Host, which also knows when it is closed.
      if (!opened.agent) remembered.set(key, opened.address);
      else remembered.delete(key);
      setPage({ id: opened.id, agent: opened.agent });
      const seen = requested.has(asked);
      requested.add(asked);
      moved(opened.address);
      const wanted = intent === "always" || (intent === "once" && !seen);
      if (opened.reused && wanted && opened.address !== next) await navigate(next);
      return { agent: opened.agent, reused: opened.reused };
    },
    navigate,
    /** Reloads; a page that never loaded is opened again, since a reload would skip it. */
    async reload() {
      if (failed.current) await navigate(address.current);
      else await invoke("embedded_browser_reload", { id: current.current });
    },
    history: (direction: "back" | "forward") =>
      invoke("embedded_browser_history", { id: current.current, direction }),
    /** The page's own address now, for opening it elsewhere. */
    location: () =>
      failed.current
        ? Promise.resolve(address.current)
        : invoke<string>("embedded_browser_location", { id: current.current }).catch(
            () => address.current,
          ),
    /** Stops showing the native page without closing it. */
    leave: forget,
    /** The Host reached this page after it opened, so an agent can act on it from now on. */
    joined() {
      remembered.delete(key);
      setPage((shown) => shown && { ...shown, agent: true });
    },
  };
}
