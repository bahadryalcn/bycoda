import { parseWorkItemLink, type WorkItemLink } from "../../../shared/model/workItemLinks";
import {
  parseIntegrationPage,
  type IntegrationPageLink,
} from "../../../shared/model/integrationLinks";

export type UserLink = {
  url: string;
  host: string;
  displayUrl: string;
  workItem?: WorkItemLink;
  integrationPage?: IntegrationPageLink;
};

/** Kept as a small utility for callers that need the stricter exact-URL rule. */
export function parseStandaloneHttpUrl(text: string): UserLink | null {
  const value = text.trim();
  if (!value || /\s/.test(value)) return null;
  return parseHttpUrl(value);
}

export function parseHttpUrl(value: string): UserLink | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username ||
    parsed.password ||
    !parsed.hostname
  ) {
    return null;
  }

  const host = parsed.hostname.replace(/\.$/, "").toLowerCase();
  const displayHost = host.startsWith("www.") ? host.slice(4) : host;
  const suffix = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}${parsed.hash}`;
  const workItem = parseWorkItemLink(parsed.href);
  const integrationPage = workItem ? null : parseIntegrationPage(parsed.href);

  return {
    url: parsed.href,
    host: displayHost,
    displayUrl: `${displayHost}${suffix}`,
    ...(workItem ? { workItem } : {}),
    ...(integrationPage ? { integrationPage } : {}),
  };
}
