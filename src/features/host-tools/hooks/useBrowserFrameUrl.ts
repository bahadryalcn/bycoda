import { useEffect, useRef } from "react";

/**
 * Owns the object URL of the browser frame on screen. The URL is made before the frame is shown,
 * so the picture can decode first; from then on it is revoked when another frame replaces it or
 * the panel closes. Hiding the panel also runs that cleanup while its frame stays in state, so
 * `renew` gives the same frame a new URL when the panel is shown again.
 */
export function useBrowserFrameUrl(src: string | undefined, renew: () => void) {
  const revoked = useRef<string | undefined>(undefined);
  const latestRenew = useRef(renew);
  latestRenew.current = renew;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- holds the shown frame's object URL, a browser resource that stays allocated until it is revoked
  useEffect(() => {
    if (!src) return;
    if (revoked.current === src) {
      latestRenew.current();
      return;
    }
    return () => {
      revoked.current = src;
      URL.revokeObjectURL(src);
    };
  }, [src]);
}
