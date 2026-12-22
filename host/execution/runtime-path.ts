import { dirname } from "node:path";

/** A packaged Host runtime folder of any version, as earlier Hosts put it on their PATH. */
const PACKAGED_RUNTIME =
  /[\\/]runtime[\\/]\d+\.\d+\.\d+[^\\/]*-(?:win32|darwin|linux)-[^\\/]+(?:[\\/]bin)?[\\/]?$/;

/**
 * PATH with the Host's own Node as the fallback. npm-based providers can start Node without a
 * separate installation, but an agent's `node` must be the one the owner's projects use.
 * A Host started by another Host inherits its PATH, so runtime folders found there are dropped.
 */
export function withHostRuntimeLast(
  path = process.env.PATH ?? "",
  runtime = dirname(process.execPath),
  platform: NodeJS.Platform = process.platform,
): string {
  const separator = platform === "win32" ? ";" : ":";
  const key = (folder: string) => {
    const trimmed = folder.replace(/^"|"$/g, "").replace(/(?<=.)[\\/]+$/, "");
    return platform === "win32" ? trimmed.toLowerCase() : trimmed;
  };
  const own = key(runtime);
  const folders = path
    .split(separator)
    .filter((folder) => folder && !PACKAGED_RUNTIME.test(folder.replace(/^"|"$/g, "")));
  while (folders.length && key(folders[0]) === own) folders.shift();
  if (!folders.some((folder) => key(folder) === own)) folders.push(runtime);
  return folders.join(separator);
}
