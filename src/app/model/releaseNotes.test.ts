import { describe, expect, it, vi } from "vitest";
import packageJson from "../../../package.json?raw";

import { formatDate, setLanguagePreference, t } from "../../shared/i18n";

vi.mock("../../shared/lib/appName", () => ({ appName: () => "Test Product Native" }));
import {
  formatReleaseDate,
  presentReleaseNotes,
  releaseNotesForVersion,
  releaseNotesMarkdown,
  releaseNotesTitle,
  releaseNotesTitleForName,
} from "./releaseNotes";

const fixture = `# Changelog

## [Unreleased]

### Added
- Future work.

## [0.1.3] - 2026-09-01

### Fixed
- Newer fix.

## [0.1.2] - 2026-08-31

### Added
- Requested feature.

## [0.1.1]

### Fixed
- Older fix.
`;

describe("releaseNotesForVersion", () => {
  it("bundles nonempty notes for the current app version", () => {
    const { version } = JSON.parse(packageJson) as { version: string };
    const notes = presentReleaseNotes(version);
    expect(notes?.version).toBe(version);
    expect(notes?.markdown.trim()).toBeTruthy();
  });

  it("extracts only the requested release", () => {
    const release = releaseNotesForVersion("0.1.2", fixture);

    expect(release?.source).toEqual({ version: "0.1.2" });
    expect(releaseNotesTitle(release!.source.version)).toBe(
      "What's new in Test Product Native 0.1.2",
    );
    expect(release?.markdown).toContain("## [0.1.2]");
    expect(release?.markdown).not.toContain("## [0.1.3]");
    expect(release?.markdown).not.toContain("## [0.1.1]");
  });

  it.each(["", "   ", "Unreleased", "9.9.9"])(
    "returns null for unavailable version %j",
    (version) => {
      expect(releaseNotesForVersion(version, fixture)).toBeNull();
    },
  );

  it("requires the heading to occupy the complete line", () => {
    const malformed = `## Prefix [0.1.2]\nNo.\n\n## [0.1.2] soon\nStill no.`;
    expect(releaseNotesForVersion("0.1.2", malformed)).toBeNull();
  });

  it.each(["## [0.1.2]\n\nUndated.", "## [0.1.2] - 2026-08-31\n\nDated."])(
    "accepts supported heading %j",
    (changelog) => {
      expect(releaseNotesForVersion("0.1.2", changelog)?.markdown).toBe(changelog);
    },
  );

  it("extracts the final release through the end of the changelog", () => {
    const release = releaseNotesForVersion("0.1.1", fixture);
    expect(release?.markdown).toContain("Older fix.");
  });

  it("escapes the requested version before matching", () => {
    expect(releaseNotesForVersion("0.1.2+test", "## [0.1.2+test]\n\nExact.")).toEqual({
      source: { version: "0.1.2+test" },
      markdown: "## [0.1.2+test]\n\nExact.",
    });
  });
});

describe("releaseNotesMarkdown", () => {
  it("resolves a stored source against the bundled changelog shape", () => {
    const release = releaseNotesForVersion("0.1.2", fixture);
    expect(releaseNotesMarkdown(release!.source, fixture)).toBe(release?.markdown);
  });
});

describe("presentReleaseNotes", () => {
  it("drops the version heading and keeps the dated body", () => {
    expect(presentReleaseNotes("0.1.2", fixture)).toEqual({
      version: "0.1.2",
      date: "2026-08-31",
      markdown: "### Added\n- Requested feature.",
    });
  });

  it("keeps undated releases without a date", () => {
    expect(presentReleaseNotes("0.1.1", fixture)).toEqual({
      version: "0.1.1",
      date: null,
      markdown: "### Fixed\n- Older fix.",
    });
  });

  it("returns null when the version is missing", () => {
    expect(presentReleaseNotes("9.9.9", fixture)).toBeNull();
  });
});

describe("formatReleaseDate", () => {
  it("formats a changelog ISO date", () => {
    expect(formatReleaseDate("2026-09-01", { formatDate })).toBe(
      formatDate(new Date(Date.UTC(2026, 8, 1)), {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }),
    );
  });

  it("follows the app locale instead of English month names", async () => {
    await setLanguagePreference("tr");
    try {
      expect(formatReleaseDate("2026-09-01", { formatDate })).toContain("Eyl");
      expect(releaseNotesTitleForName("1.0.0", "App", t)).toBe("App 1.0.0 sürümündeki yenilikler");
    } finally {
      await setLanguagePreference("en");
    }
  });

  it.each(["soon", "2026-13-01", "2026-09-1"])("leaves invalid date %j alone", (value) => {
    expect(formatReleaseDate(value, { formatDate })).toBe(value);
  });
});

it.each(["0.1.2", "", "Unreleased", "  version  "])(
  "keeps the explicit-name title identical for %j",
  (version) => {
    expect(releaseNotesTitleForName(version, "Test Product Native", t)).toBe(
      releaseNotesTitle(version),
    );
  },
);
