// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dropMessagingAccount } from "../../messaging/model/messagingCache";
import { findMailMentions } from "../../messaging/public/mailRefs";
import { mentionTokenAt, replaceMentionToken } from "../../files/public/fileMentions";
import { saveExperimentalFeature } from "../../settings/public/experimentalFeatures";
import { deleteScopedMentionAtCaret, scopedMentionRanges } from "./composerMentionScopes";
import {
  clearMailMentionTitles,
  findMailMentionRanges,
  mailMentionAliasHint,
  mailMentionChipLabel,
  mailMentionHintRows,
  mailMentionInsertLabel,
  mailMentionItemRows,
  mailMentionOf,
  parseMailMentionQuery,
  rememberMailMentionTitle,
} from "./mailMentions";

const REF_A = "550e8400-e29b-41d4-a716-446655440000_1734000000000_0123456789abcdef0123456789abcdef";
const REF_B = "11111111-2222-3333-4444-555555555555_42_fedcba9876543210fedcba9876543210";

beforeEach(() => {
  localStorage.clear();
  clearMailMentionTitles();
});

afterEach(() => {
  clearMailMentionTitles();
  localStorage.clear();
});

describe("mail mentions model", () => {
  it("matches Mail shortcut hints for @, @ma and @email without matching unrelated text", () => {
    for (const query of ["", "m", "ma", "mai", "mail", "MAIL", "e", "em", "email", "Email"]) {
      expect(mailMentionAliasHint(query)).toBeDefined();
      const rows = mailMentionHintRows(query);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.relative).toBe("mail:");
      expect(mailMentionOf(rows[0]!)).toEqual({ kind: "hint", token: "mail:" });
    }
    for (const query of ["invoice", "ma:", "mail:", "email:", "github", "src/app.ts"]) {
      expect(mailMentionHintRows(query)).toEqual([]);
    }
  });

  it("parses explicit @mail: and @email: scopes and returns the query after the colon", () => {
    expect(parseMailMentionQuery("mail:")).toEqual({ alias: "mail", needle: "" });
    expect(parseMailMentionQuery("email:")).toEqual({ alias: "email", needle: "" });
    expect(parseMailMentionQuery("MAIL:invoice")).toEqual({ alias: "mail", needle: "invoice" });
    expect(parseMailMentionQuery("Email:Q4-budget")).toEqual({
      alias: "email",
      needle: "Q4-budget",
    });
    expect(parseMailMentionQuery("mail")).toBeNull();
    expect(parseMailMentionQuery("email")).toBeNull();
    expect(parseMailMentionQuery("ma:invoice")).toBeNull();
  });

  it("inserts shortcut and selected mail tokens without doubling the @ prefix", () => {
    const hint = mailMentionHintRows("ma")[0]!;
    const hintLabel = mailMentionInsertLabel(mailMentionOf(hint)!);
    expect(replaceMentionToken("See @ma", mentionTokenAt("See @ma", 7)!, hintLabel, false)).toBe(
      "See @mail:",
    );

    const rows = mailMentionItemRows(
      [{ token: `@mail:${REF_A}`, title: "Q4 Invoice", subtitle: "billing@acme.com" }],
      "invoice",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.positions.length).toBeGreaterThan(0);
    const itemLabel = mailMentionInsertLabel(mailMentionOf(rows[0]!)!);
    const draft = "Check @email:inv next";
    const token = mentionTokenAt(draft, 16)!;
    expect(replaceMentionToken(draft, token, itemLabel, true)).toBe(`Check @mail:${REF_A} next`);
  });

  it("matches messaging mailRefs parity for valid refs, punctuation, code and blockquotes", () => {
    const text = [
      `Read @mail:${REF_A}, (@email:${REF_B}).`,
      `Ignore \`@mail:${REF_A}\` and person@mail:${REF_A} and @mail:not-a-ref.`,
      `> @mail:${REF_A}`,
      `Also @mail:550e8400-e29b-41d4-a716-446655440000_9999999999999999_0123456789abcdef0123456789abcdef`,
    ].join("\n");

    expect(findMailMentionRanges(text)).toEqual(findMailMentions(text));
    expect(scopedMentionRanges(text).filter((range) => range.kind === "mail")).toEqual([
      {
        start: text.indexOf(`@mail:${REF_A}`),
        end: text.indexOf(`@mail:${REF_A}`) + `@mail:${REF_A}`.length,
        kind: "mail",
      },
      {
        start: text.indexOf(`@email:${REF_B}`),
        end: text.indexOf(`@email:${REF_B}`) + `@email:${REF_B}`.length,
        kind: "mail",
      },
    ]);
  });

  it("deletes a completed @mail: mention as one atomic token", () => {
    const draft = `Ask @github:owner/repo#42 and @mail:${REF_A} `;
    const removed = deleteScopedMentionAtCaret(draft, draft.length, "back");
    expect(removed).toEqual({
      text: "Ask @github:owner/repo#42 and ",
      caret: draft.indexOf(`@mail:${REF_A}`),
      end: draft.length,
    });
  });

  it("shows compact readable remembered titles while email is enabled and purges on disable", () => {
    const token = `@mail:${REF_A}`;
    expect(mailMentionChipLabel(token, "Mail")).toBe("Mail");

    // Disabled by default: remembering is ignored.
    rememberMailMentionTitle(token, "Secret invoice");
    expect(mailMentionChipLabel(token, "Mail")).toBe("Mail");

    saveExperimentalFeature("messaging-email", true);
    rememberMailMentionTitle(
      token,
      "Quarterly invoice reconciliation with a very long subject line that should truncate cleanly",
    );
    const label = mailMentionChipLabel(token, "Mail");
    expect(label.startsWith("Mail · Quarterly invoice")).toBe(true);
    expect(label.length).toBeLessThan(50);
    // Works for @email: alias pointing to the same ref too.
    expect(mailMentionChipLabel(`@email:${REF_A}`, "Mail")).toBe(label);
    // Remote / disallowed callers never see local desktop titles.
    expect(mailMentionChipLabel(token, "Mail", false)).toBe("Mail");
    dropMessagingAccount(REF_A.split("_")[0]!);
    expect(mailMentionChipLabel(token, "Mail")).toBe("Mail");
    rememberMailMentionTitle(token, "Invoice");

    // Turning email off purges cached titles immediately.
    saveExperimentalFeature("messaging-email", false);
    expect(mailMentionChipLabel(token, "Mail")).toBe("Mail");
    saveExperimentalFeature("messaging-email", true);
    expect(mailMentionChipLabel(token, "Mail")).toBe("Mail");
  });
});
