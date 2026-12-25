import { t } from "../../../../shared/i18n";
import type { StatusDotProps } from "../../../../shared/ui/StatusDot";
import type { DeviceState } from "../../model/deviceStatus";
import type { MeshNode, MeshShareNode } from "../../model/networkMesh";
import { stateCopy } from "../tunnelCopy";

/** "attention" still works, but wants a look: open to the internet, or due for an update. */
export type NodeTone = DeviceState | "attention";

function shareState(node: MeshShareNode) {
  if (node.live) return t("Public");
  // Ready without an address yet: the provider still has to answer.
  return stateCopy(node.tunnel.state === "ready" ? "starting" : node.tunnel.state);
}

const providers = { cloudflare: "Cloudflare", ngrok: "ngrok", tailscale: "Tailscale Funnel" };

/** The words and the tone of one device or shared link, the same on the map, in the list and in
 * the details. */
export function nodePresentation(node: MeshNode): { title: string; label: string; tone: NodeTone } {
  if (node.kind !== "share") {
    const { label, state, online } = node.status;
    return { title: node.name, label, tone: state === "needs-you" && online ? "attention" : state };
  }
  return {
    title: node.title,
    label: `${shareState(node)} · ${providers[node.tunnel.provider]}`,
    tone: node.live ? "attention" : node.tunnel.state === "error" ? "needs-you" : "idle",
  };
}

export const NODE_DOT: Record<NodeTone, Pick<StatusDotProps, "tone" | "appearance" | "hollow">> = {
  connected: { tone: "success" },
  connecting: { tone: "accent" },
  "not-answering": { tone: "muted", appearance: "presence", hollow: true },
  "needs-you": { tone: "danger" },
  idle: { tone: "muted" },
  off: { tone: "muted", appearance: "presence", hollow: true },
  attention: { tone: "warning" },
};
