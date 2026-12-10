/**
 * Pages of the account portal that the desktop app opens in the browser. The portal origin is
 * a build-time setting (`VITE_BYCODA_ACCOUNT_PORTAL_URL`); without it every function returns
 * `null` and the UI hides the link.
 */
import { getLocale } from "../../../shared/i18n";

function portal(path: string): string | null {
  const raw = (import.meta.env?.VITE_BYCODA_ACCOUNT_PORTAL_URL as string | undefined)?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
    const destination = new URL(path, url.origin);
    destination.searchParams.set("lang", getLocale());
    return destination.href;
  } catch {
    return null;
  }
}

export const accountWebUrl = () => portal("/");
export const securityUrl = () => portal("/security");
export const deleteAccountUrl = () => portal("/delete");
export const exportDataUrl = () => portal("/export");
export const accountAppearancesUrl = () => portal("/appearances");
export const accountAppearanceUrl = (code: string) => {
  const trimmed = code.trim();
  return trimmed ? portal(`/appearances/${encodeURIComponent(trimmed)}`) : null;
};
