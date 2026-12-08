/** Public connections contract; exports stay explicit to preserve load isolation. */
export {
  featureHost,
  hostFeatureRequest,
  hostToolRequest,
  hostToolSupports,
  listHostToolMachines,
  SSH_DEVICE_SOURCES_CAPABILITY,
} from "../model/hostFeatureClient";
export type { HostToolTarget } from "../model/hostToolTarget";
