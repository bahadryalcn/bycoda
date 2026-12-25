import type { SmartHomeApprovalSummary } from "../smart-home/smart-home-tools";

/** What the owner reads before a home change. Names come from Home Assistant, so they stay quoted. */
export function homeReviewFields({
  operation,
  summary,
}: Pick<SmartHomeApprovalSummary, "operation" | "summary">): Record<string, unknown> {
  if (operation.kind !== "smart-home-set") return { summary, operation };
  const line = (device: (typeof operation.devices)[number]) =>
    `${JSON.stringify(device.friendlyName)} [${device.entityId}]${device.area ? ` in ${JSON.stringify(device.area)}` : ""}: ${device.service}, now ${JSON.stringify(device.beforeState)}${device.sensitive ? `. Always asks: ${device.sensitive}` : ""}`;
  const sensitive = operation.devices.filter((device) => device.sensitive);
  const others = operation.devices.filter((device) => !device.sensitive);
  return {
    action: `${operation.requestedAction} on ${operation.deviceCount} devices`,
    ...(Object.keys(operation.parameters).length ? { parameters: operation.parameters } : {}),
    ...(sensitive.length ? { sensitiveDevices: sensitive.map(line).join("\n") } : {}),
    ...(others.length ? { devices: others.map(line).join("\n") } : {}),
    ...(operation.skipped?.length
      ? {
          notChanged: operation.skipped
            .map(
              (device) =>
                `${JSON.stringify(device.friendlyName)} [${device.entityId}]: ${device.reason}`,
            )
            .join("\n"),
        }
      : {}),
  };
}
