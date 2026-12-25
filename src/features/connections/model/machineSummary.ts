/** What this page's own check learned about a machine. */
export type MachineProbeResult = "connected" | "provider" | "update" | "offline";

export type MachineRouteKind = "lan" | "tailscale" | "tunnel" | "ssh" | "url";

/** Which way in an address is, from the address alone. */
export function routeKindOfAddress(address: string): MachineRouteKind {
  const host = address
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/^[^@/]*@/, "")
    .replace(/[:/].*$/, "")
    .toLowerCase();
  if (host.endsWith(".trycloudflare.com")) return "tunnel";
  const parts = host.split(".").map(Number);
  if (
    parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part < 256)
  ) {
    const [a, b] = parts as [number, number];
    if (a === 100 && b >= 64 && b <= 127) return "tailscale";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127)
      return "lan";
  }
  if (host.endsWith(".ts.net")) return "tailscale";
  return host === "localhost" ? "lan" : "ssh";
}
