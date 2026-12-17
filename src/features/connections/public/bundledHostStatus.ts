/** Public connections contract; exports stay explicit to preserve load isolation. */
export {
  bundledHostWaitsForSessions,
  isBundledHostUpgradeActive,
  useBundledHostStatus,
  type BundledHostStatus,
} from "../model/bundledHostStatus";
