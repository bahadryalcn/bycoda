import { createRequire } from "node:module";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, extname } from "node:path";

const require = createRequire(import.meta.url);
/** Private trusted-artifact loader. No discovery, GUI/profile lookup or fallback. */
export function loadPhysicalStoreAdmission(explicitArtifact) {
  if (
    typeof explicitArtifact !== "string" ||
    !isAbsolute(explicitArtifact) ||
    extname(explicitArtifact) !== ".node"
  )
    throw new TypeError("An explicit absolute .node artifact path is required");
  const canonical = realpathSync(explicitArtifact);
  if (extname(canonical) !== ".node")
    throw new TypeError("The resolved physical admission artifact must have a .node extension");
  if (!statSync(canonical).isFile())
    throw new TypeError("Physical admission artifact must be a regular file");
  const native = require(canonical);
  if (
    native.mechanicalAbiVersion?.() !== 2 ||
    typeof native.openRegistry !== "function" ||
    typeof native.registryRootForDatabase !== "function" ||
    typeof native.sqliteExtensionEntryPoint !== "function" ||
    typeof native.connectionAttestationSupported !== "function" ||
    native.sqliteExtensionEntryPoint() !== "sqlite3_bycodaphysical_init"
  )
    throw new Error("Unsupported physical admission mechanical ABI");
  return Object.freeze({
    mechanicalAbiVersion: native.mechanicalAbiVersion,
    windowsProcessBirths:
      typeof native.windowsProcessBirths === "function" ? native.windowsProcessBirths : undefined,
    windowsListeners:
      typeof native.windowsListeners === "function" ? native.windowsListeners : undefined,
    windowsTerminateTree:
      typeof native.windowsTerminateTree === "function" ? native.windowsTerminateTree : undefined,
    windowsConsoleMembers:
      typeof native.windowsConsoleMembers === "function" ? native.windowsConsoleMembers : undefined,
    renameNoReplace:
      typeof native.renameNoReplace === "function" ? native.renameNoReplace : undefined,
    guardedMove: typeof native.guardedMove === "function" ? native.guardedMove : undefined,
    openRegistry: native.openRegistry,
    registryRootForDatabase: native.registryRootForDatabase,
    sqliteExtensionEntryPoint: native.sqliteExtensionEntryPoint,
    connectionAttestationSupported: native.connectionAttestationSupported,
  });
}
