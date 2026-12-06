import bundledChangelog from "../../../CHANGELOG.md?raw";
import { t, type BoundFormat } from "../../shared/i18n";
import { appName } from "../../shared/lib/appName";

type Translate = typeof t;

export type ReleaseNotesTabSource = {
  version: string;
};

export type ReleaseNotesDocument = {
  source: ReleaseNotesTabSource;
  markdown: string;
};

export function releaseNotesTitle(version: string): string {
  return releaseNotesTitleForName(version, appName(), t);
}

/** Release title using the caller's reactive product name and `useT()` translator. */
export function releaseNotesTitleForName(
  version: string,
  name: string,
  translate: Translate,
): string {
  return translate("What's new in {p0}", { p0: `${name} ${version}` });
}

export function releaseNotesForVersion(
  version: string,
  changelog: string = bundledChangelog,
): ReleaseNotesDocument | null {
  const normalized = version.trim();
  if (!normalized || normalized === "Unreleased") return null;

  const escapedVersion = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = new RegExp(`^## \\[${escapedVersion}\\](?: - \\d{4}-\\d{2}-\\d{2})?\\r?$`, "gm");
  const match = heading.exec(changelog);
  if (!match) return null;

  const nextHeading = /^## /gm;
  nextHeading.lastIndex = match.index + match[0].length;
  const next = nextHeading.exec(changelog);
  const markdown = changelog.slice(match.index, next?.index).trimEnd();

  return {
    source: { version: normalized },
    markdown,
  };
}

export function releaseNotesMarkdown(
  source: ReleaseNotesTabSource,
  changelog: string = bundledChangelog,
): string | null {
  return releaseNotesForVersion(source.version, changelog)?.markdown ?? null;
}

export type ReleaseNotesPresentation = {
  version: string;
  date: string | null;
  markdown: string;
};

/** Changelog body for the What's new modal: version heading lives in the chrome. */
export function presentReleaseNotes(
  version: string,
  changelog: string = bundledChangelog,
): ReleaseNotesPresentation | null {
  const release = releaseNotesForVersion(version, changelog);
  if (!release) return null;

  const escapedVersion = release.source.version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = new RegExp(`^## \\[${escapedVersion}\\](?: - (\\d{4}-\\d{2}-\\d{2}))?\\r?\\n*`);
  const match = heading.exec(release.markdown);

  return {
    version: release.source.version,
    date: match?.[1] ?? null,
    markdown: match ? release.markdown.slice(match[0].length).trimStart() : release.markdown,
  };
}

/** `format` is the caller's `useFormat()` in render, so the date follows a language change. */
export function formatReleaseDate(
  iso: string,
  { formatDate }: Pick<BoundFormat, "formatDate">,
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  // Reject dates that roll over (month 13, day 31 of a short month).
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return iso;
  return formatDate(date, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
