import { describe, expect, it } from "vitest";
import {
  formatAttachmentSize,
  formatBytes,
  formatCompactCount,
  formatDays,
  formatDuration,
  formatElapsed,
  formatFileSize,
  formatGitGraphRelativeTime,
  formatImportBytes,
  formatImportDate,
  formatLiveElapsed,
  formatArchiveDate,
  formatChatDate,
  formatRecentRelative,
  formatGitGraphAbsoluteTime,
  formatRelativeTime,
  formatResetDuration,
  formatTokens,
  formatUnambiguousCompact,
  formatUsageTokens,
} from "./format";
import { LANGUAGES } from "./languages";
import { getLanguagePreference, setLanguagePreference, t } from "./core";

const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);

describe("legacy date labels", () => {
  it.each(LANGUAGES)("preserves import dates in $value", async ({ value }) => {
    const previous = getLanguagePreference();
    try {
      await setLanguagePreference(value);
      expect(formatElapsed(65_000)).toBe(t("{p0}m {p1}s", { p0: 1, p1: 5 }));
      expect(formatElapsed(3_600_000)).toBe(t("{p0}m", { p0: 60 }));
      expect(formatElapsed(null)).toBeNull();
      expect(formatImportDate(0)).toBe("unknown date");
      expect(formatImportDate(NOW)).toBe(
        new Date(NOW).toLocaleDateString(value, {
          year: "numeric",
          month: "short",
          day: "numeric",
        }),
      );
    } finally {
      await setLanguagePreference(previous);
    }
  });

  it("uses the app language for short dates, invalid values and calendar-year selection", async () => {
    const previous = getLanguagePreference();
    try {
      for (const locale of ["en", "tr"] as const) {
        await setLanguagePreference(locale);
        for (const at of [NOW, Date.UTC(2024, 0, 2, 12)]) {
          expect(formatArchiveDate(at)).toBe(
            new Intl.DateTimeFormat(locale, {
              month: "short",
              day: "numeric",
              year: "numeric",
            }).format(new Date(at)),
          );
          expect(formatChatDate(at, NOW)).toBe(
            new Intl.DateTimeFormat(locale, {
              day: "numeric",
              month: "short",
              ...(new Date(at).getFullYear() === new Date(NOW).getFullYear()
                ? {}
                : { year: "numeric" }),
            }).format(new Date(at)),
          );
        }
        expect(formatRecentRelative(NOW - 8 * 86_400_000, NOW)).toBe(
          new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(
            new Date(NOW - 8 * 86_400_000),
          ),
        );
      }
      await setLanguagePreference("en");
      expect(formatChatDate(Date.UTC(2026, 10, 28, 12), NOW)).toContain("Nov");
      expect(formatRecentRelative(NOW - 8 * 86_400_000, NOW)).toContain("Oct");
      await setLanguagePreference("tr");
      expect(formatChatDate(Date.UTC(2026, 10, 28, 12), NOW)).toContain("Kas");
      expect(formatRecentRelative(NOW - 8 * 86_400_000, NOW)).toContain("Eki");
      for (const at of [Number.NaN, 0, -1, Infinity]) expect(formatArchiveDate(at)).toBe("");
      expect(formatGitGraphAbsoluteTime(NOW / 1000, "tr", "UTC")).toBe(
        new Date(NOW).toLocaleString("tr", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "UTC",
        }),
      );
    } finally {
      await setLanguagePreference(previous);
    }
  });
});

describe("legacy compact labels", () => {
  it("preserves byte and count rounding at unit boundaries", () => {
    expect([formatImportBytes(1536), formatAttachmentSize(1536), formatFileSize(1536)]).toEqual([
      "2 KB",
      "2 KB",
      "1.5 KB",
    ]);
    expect([formatTokens(1500), formatUsageTokens(1500)]).toEqual(["1.5K", "1.5K"]);
    expect([formatTokens(10_000), formatUsageTokens(10_000)]).toEqual(["10K", "10.0K"]);
    expect(formatAttachmentSize(0)).toBeNull();
  });
  it("keeps git graph ages in seconds", () => {
    expect(formatGitGraphRelativeTime(0, 59_000)).toBe("now");
    expect(formatGitGraphRelativeTime(0, 60_000)).toBe("1m");
    expect(formatGitGraphRelativeTime(0, 3_600_000)).toBe("1h");
    expect(formatGitGraphRelativeTime(0, 86_400_000)).toBe("1d");
  });
  it("preserves elapsed rounding and minute labels", () => {
    expect(formatElapsed(null)).toBeNull();
    expect(formatElapsed(0)).toBe("1s");
    expect(formatElapsed(59_500)).toBe("1m");
    expect(formatElapsed(3_661_000)).toBe("61m 1s");
  });

  it("formats elapsed durations in Turkish with dk and sn units", async () => {
    const previous = getLanguagePreference();
    try {
      await setLanguagePreference("tr");
      expect(formatElapsed(0)).toBe("1 sn");
      expect(formatElapsed(73_000)).toBe("1 dk 13 sn");
      expect(formatElapsed(600_000)).toBe("10 dk");
      expect(formatElapsed(1_576_000)).toBe("26 dk 16 sn");
      expect(formatLiveElapsed(0, 73_000)).toBe("1 dk 13 sn");
      expect(formatLiveElapsed(0, 3_600_000)).toBe("1 sa");
      expect(formatLiveElapsed(0, 3_720_000)).toBe("1 sa 2 dk");
    } finally {
      await setLanguagePreference(previous);
    }
  });

  it.each(LANGUAGES)("matches runtime compact formatting in $value", ({ value }) => {
    for (const count of [-1, 0, 999, 999.5, 1_234, 1_000_000, Number.NaN, Infinity]) {
      expect(formatCompactCount(count, value)).toBe(
        new Intl.NumberFormat(value, {
          notation: "compact",
          maximumFractionDigits: count >= 1000 ? 1 : 0,
        }).format(Math.max(0, Math.round(count))),
      );
    }
  });
});

describe("formatRelativeTime", () => {
  it("reads as now within a minute and picks the largest fitting unit", () => {
    expect(formatRelativeTime(NOW - 20_000, { now: NOW, locale: "en" })).toBe("now");
    expect(formatRelativeTime(NOW - 3 * 60_000, { now: NOW, locale: "en" })).toBe("3 minutes ago");
    expect(formatRelativeTime(NOW - 2 * 3_600_000, { now: NOW, locale: "en" })).toBe("2 hours ago");
    expect(formatRelativeTime(NOW - 24 * 3_600_000, { now: NOW, locale: "en" })).toBe("yesterday");
    expect(formatRelativeTime(NOW + 3 * 86_400_000, { now: NOW, locale: "en" })).toBe("in 3 days");
    expect(formatRelativeTime(NOW - 400 * 86_400_000, { now: NOW, locale: "en" })).toBe(
      "last year",
    );
  });

  it("follows the requested locale and style", () => {
    expect(formatRelativeTime(NOW - 5 * 60_000, { now: NOW, locale: "tr" })).toBe("5 dakika önce");
    expect(
      formatRelativeTime(NOW - 5 * 60_000, { now: NOW, locale: "en", style: "narrow" }),
    ).toMatch(/5\s?m(in)?\.? ago/);
  });

  it("returns empty text for an invalid instant", () => {
    expect(formatRelativeTime(Number.NaN, { now: NOW })).toBe("");
  });
});

describe("formatBytes", () => {
  it("steps through units with one decimal below ten", () => {
    expect(formatBytes(512, { locale: "en" })).toBe("512 B");
    expect(formatBytes(1536, { locale: "en" })).toBe("1.5 KB");
    expect(formatBytes(12 * 1024 * 1024, { locale: "en" })).toBe("12 MB");
    expect(formatBytes(3.25 * 1024 ** 3, { locale: "en" })).toBe("3.3 GB");
    expect(formatBytes(1500, { locale: "en", base: 1000 })).toBe("1.5 KB");
  });

  it("rejects negative and non-finite input", () => {
    expect(formatBytes(-1)).toBe("");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("");
  });
});

describe("formatDuration", () => {
  it("formats compact labels", () => {
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(65_000)).toBe("1m 05s");
    expect(formatDuration(3_905_000)).toBe("1h 05m");
    expect(formatDuration(-5)).toBe("0s");
  });

  it("formats clock labels", () => {
    expect(formatDuration(42_000, { style: "clock" })).toBe("0:42");
    expect(formatDuration(3_909_000, { style: "clock" })).toBe("1:05:09");
  });
});

describe("formatDays", () => {
  it("uses the plural forms of the language", () => {
    expect(formatDays(1, "en")).toBe("1 day");
    expect(formatDays(2, "en")).toBe("2 days");
    expect(formatDays(1, "de")).toBe("1 Tag");
    expect(formatDays(2, "de")).toBe("2 Tage");
    expect(formatDays(0, "en")).toBe("0 days");
    expect(formatDays(Number.NaN, "en")).toBe("0 days");
  });
});

describe("formatResetDuration locale units", () => {
  const span = 3 * 86_400_000 + 15 * 3_600_000;
  it("keeps compact English units", () => {
    expect(formatResetDuration(span, "en")).toBe("3d 15h");
  });
  it("uses the unit names of the requested language", () => {
    expect(formatResetDuration(span, "tr")).toBe("3 gün 15 sa.");
    expect(formatResetDuration(47 * 60_000, "tr")).toBe("47 dk.");
  });
});

describe("formatUnambiguousCompact", () => {
  it("spells out thousands where the short form is a bare B", () => {
    expect(formatUnambiguousCompact(54_600, "tr")).toMatch(/bin/);
    expect(formatUnambiguousCompact(54_600, "en")).toBe("54.6K");
  });
});
