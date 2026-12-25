import { lookupEmailDomain } from "../../../messaging";

/** Discovery is optional. Offline and older clients can still configure servers manually. */
export async function discoverEmailSettings(address: string) {
  const parts = address.trim().split("@");
  if (parts.length !== 2 || !parts[0]) return null;
  const domain = parts[1].toLowerCase();
  if (!domain.includes(".") || !/^[a-z0-9.-]+$/.test(domain)) return null;
  return lookupEmailDomain(domain).catch(() => null);
}
