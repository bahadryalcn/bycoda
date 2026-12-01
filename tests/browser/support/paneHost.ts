import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/**
 * Replaces only the pane's Host connection; the pane, transcript and composer stay the real ones.
 * `file` is the stand-in, relative to this folder.
 */
export function paneHostFixture(file = "./PaneTransport.tsx"): Plugin {
  const transport = fileURLToPath(new URL(file, import.meta.url));
  return {
    name: "bycoda-pane-host-fixture",
    enforce: "pre",
    resolveId(source, importer) {
      return source === "../ui/RemoteSession" &&
        importer?.replaceAll("\\", "/").endsWith("/connections/public/RemoteSession.ts")
        ? transport
        : undefined;
    },
  };
}
