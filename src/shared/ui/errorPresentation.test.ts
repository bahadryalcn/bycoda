import { describe, expect, it } from "vitest";
import {
  ERROR_HEADLINE_CHARS,
  ERROR_INLINE_MAX_CHARS,
  ERROR_PROSE_MAX_CHARS,
  errorHeadline,
  isTechnicalErrorText,
  resolveErrorPresentation,
  sameErrorText,
  type ErrorSurface,
} from "./errorPresentation";

const PROSE: ErrorSurface[] = ["banner", "card", "state", "toast"];
/** The Claude subscription past-due failure from the owner screenshot: one 217-character sentence. */
const PAST_DUE =
  "Your Claude subscription payment is past due. Update your payment method at https://claude.ai/settings/billing to keep using Claude Code. Usage stays paused until the outstanding invoice is paid in full by its owners.";
const STACK = "TypeError: x is undefined\n    at Foo (bar.ts:1:1)\n    at run (main.ts:4:2)";

describe("sameErrorText", () => {
  it("ignores case, whitespace runs and trailing punctuation", () => {
    expect(sameErrorText("Couldn’t open the folder.", "couldn’t  open the folder")).toBe(true);
    expect(sameErrorText("Failed!", "failed…")).toBe(true);
    expect(sameErrorText("Failed", "Failed to load")).toBe(false);
    expect(sameErrorText(undefined, "x")).toBe(false);
  });
});

describe("isTechnicalErrorText", () => {
  it("flags stacks, dumps, protocol text, stderr and long line runs", () => {
    expect(isTechnicalErrorText(STACK)).toBe(true);
    expect(
      isTechnicalErrorText(`{"error":{"type":"overloaded_error","message":"${"x".repeat(80)}"}}`),
    ).toBe(true);
    expect(isTechnicalErrorText('{\n  "error": "bad"\n}')).toBe(true);
    expect(isTechnicalErrorText("HTTP/1.1 502 Bad Gateway")).toBe(true);
    expect(isTechnicalErrorText("Traceback (most recent call last):\n  File x")).toBe(true);
    expect(isTechnicalErrorText("Failed\nCaused by: io error")).toBe(true);
    expect(isTechnicalErrorText("stderr: permission denied")).toBe(true);
    expect(isTechnicalErrorText("a\nb\nc\nd\ne")).toBe(true);
  });

  it("keeps sentences, short objects and up to four lines as prose", () => {
    expect(isTechnicalErrorText(PAST_DUE)).toBe(false);
    expect(isTechnicalErrorText('{"ok":false}')).toBe(false);
    expect(isTechnicalErrorText("One.\nTwo.\nThree.\nFour.")).toBe(false);
    expect(isTechnicalErrorText("Look at the settings page")).toBe(false);
  });
});

describe("errorHeadline", () => {
  it("keeps a short first line and shortens a long one", () => {
    expect(errorHeadline("  Port in use\nmore")).toBe("Port in use");
    expect(errorHeadline("x".repeat(200))).toHaveLength(ERROR_HEADLINE_CHARS);
  });

  it("cuts before a link instead of through it", () => {
    const line =
      "Usage is paused because the latest invoice for this workspace could not be charged. Pay it at https://claude.ai/settings/billing/invoices/latest to continue.";
    const headline = errorHeadline(line);
    expect(headline).toBe(
      "Usage is paused because the latest invoice for this workspace could not be charged. Pay it at…",
    );
    expect(headline).not.toContain("https://");
    // A link that ends before the cut is kept whole.
    expect(errorHeadline(PAST_DUE)).toContain("https://claude.ai/settings/billing");
    expect(errorHeadline(PAST_DUE)).toHaveLength(ERROR_HEADLINE_CHARS);
  });
});

describe("resolveErrorPresentation", () => {
  it("shows a 44-character reason as written on every surface", () => {
    const detail = "The selected model is not available right no";
    expect(detail).toHaveLength(44);
    for (const surface of [...PROSE, "inline"] as const) {
      expect(resolveErrorPresentation({ detail, surface })).toEqual({ body: detail });
    }
  });

  it("shows a 120-character single line directly and offers copy on prose surfaces", () => {
    const detail = `${"a".repeat(119)}.`;
    expect(detail).toHaveLength(120);
    expect(resolveErrorPresentation({ detail, surface: "card" })).toEqual({
      body: detail,
      copyText: detail,
    });
    expect(resolveErrorPresentation({ detail, surface: "inline" })).toEqual({ body: detail });
  });

  it("shows the 217-character past-due error whole with no Details on every prose surface", () => {
    expect(PAST_DUE).toHaveLength(217);
    for (const surface of PROSE) {
      const shown = resolveErrorPresentation({ detail: PAST_DUE, surface });
      expect(shown.body).toBe(PAST_DUE);
      expect(shown.title).toBeUndefined();
      expect(shown.disclosure).toBeUndefined();
      expect(shown.copyText).toBe(PAST_DUE);
    }
  });

  it("shows the past-due reason as the body under a caller title", () => {
    for (const surface of PROSE) {
      expect(
        resolveErrorPresentation({ title: "Claude is unavailable", detail: PAST_DUE, surface }),
      ).toEqual({ title: "Claude is unavailable", body: PAST_DUE, copyText: PAST_DUE });
    }
  });

  it("keeps the inline budget at 160 characters on one line", () => {
    const fits = `${"b".repeat(ERROR_INLINE_MAX_CHARS - 1)}.`;
    expect(resolveErrorPresentation({ detail: fits, surface: "inline" })).toEqual({ body: fits });
    const long = `${"b".repeat(ERROR_INLINE_MAX_CHARS)}.`;
    const shown = resolveErrorPresentation({ detail: long, surface: "inline" });
    expect(shown.disclosure).toBe(long);
    expect(shown.title).toHaveLength(ERROR_HEADLINE_CHARS);
    expect(resolveErrorPresentation({ detail: PAST_DUE, surface: "inline" }).disclosure).toBe(
      PAST_DUE,
    );
  });

  it("splits a three-line plain error into a title and a body", () => {
    const detail = "Could not start the session:\nThe model is unavailable.\nTry another model.";
    for (const surface of PROSE) {
      expect(resolveErrorPresentation({ detail, surface })).toEqual({
        title: "Could not start the session",
        body: "The model is unavailable. Try another model.",
      });
    }
    // One line only fits inline; the rest goes behind Details.
    expect(resolveErrorPresentation({ detail, surface: "inline" })).toEqual({
      title: "Could not start the session:",
      disclosure: detail,
    });
  });

  it("puts a five-line error behind Details with its first line as the title", () => {
    const detail = "First line\nsecond\nthird\nfourth\nfifth";
    expect(resolveErrorPresentation({ detail, surface: "card" })).toEqual({
      title: "First line",
      disclosure: detail,
    });
  });

  it("puts a stack trace behind Details", () => {
    expect(resolveErrorPresentation({ detail: STACK, surface: "banner" })).toEqual({
      title: "TypeError: x is undefined",
      disclosure: STACK,
    });
    expect(
      resolveErrorPresentation({ title: "Couldn’t run", detail: STACK, surface: "card" }),
    ).toEqual({ title: "Couldn’t run", disclosure: STACK });
  });

  it("puts a JSON payload behind Details", () => {
    const detail = JSON.stringify({ error: { type: "invalid_request", message: "x".repeat(90) } });
    const shown = resolveErrorPresentation({ title: "Request failed", detail, surface: "toast" });
    expect(shown).toEqual({ title: "Request failed", disclosure: detail });
  });

  it("drops a detail that repeats the title or message", () => {
    expect(
      resolveErrorPresentation({
        title: "Couldn’t save.",
        detail: "couldn’t save",
        surface: "card",
      }),
    ).toEqual({ title: "Couldn’t save." });
    expect(
      resolveErrorPresentation({
        message: "Port in use",
        detail: "Port in use.",
        surface: "inline",
      }),
    ).toEqual({ body: "Port in use" });
  });

  it("keeps a distinct detail behind Details when a message already fills the body", () => {
    expect(
      resolveErrorPresentation({
        title: "Failed",
        message: "Retry it",
        detail: "Short",
        surface: "state",
      }),
    ).toEqual({ title: "Failed", body: "Retry it", disclosure: "Short" });
  });

  it("goes behind Details past the prose budget", () => {
    const detail = `${"c".repeat(ERROR_PROSE_MAX_CHARS)}.`;
    expect(resolveErrorPresentation({ detail, surface: "card" }).disclosure).toBe(detail);
    expect(
      resolveErrorPresentation({ title: "Failed", detail, surface: "banner" }).disclosure,
    ).toBe(detail);
  });

  it("treats key: value field records as diagnostics", () => {
    const detail = "machine: Office Mac\ndata: conversation\nreason: Machine is unreachable";
    expect(isTechnicalErrorText(detail)).toBe(true);
    expect(
      resolveErrorPresentation({ title: "Showing last loaded data", detail, surface: "toast" })
        .disclosure,
    ).toBe(detail);
  });

  it("discloses the raw text exactly as written", () => {
    const detail = `${"Complete failure detail. ".repeat(20)}`;
    expect(resolveErrorPresentation({ title: "Failed", detail, surface: "card" }).disclosure).toBe(
      detail,
    );
  });

  it("returns nothing for an empty detail", () => {
    expect(resolveErrorPresentation({ detail: "  ", surface: "card" })).toEqual({});
  });
});
