import { describe, expect, it } from "vitest";
import {
  MAX_MAIL_BYTES,
  beginMailSend,
  completeMailSend,
  dropMailDraftsForAccount,
  emptyMailDraft,
  encodeMailFiles,
  mailFilesFit,
  parseMailRecipients,
  readMailDraft,
  writeMailDraft,
} from "./mailDrafts";

describe("mail drafts", () => {
  it("retains a retry identity while the same mail stays pending and leaves newer edits intact", () => {
    const key = "test-retry";
    const draft = emptyMailDraft("first", "Original text");
    writeMailDraft(key, draft);
    const first = "00000000-0000-4000-8000-000000000001";
    const duplicate = "00000000-0000-4000-8000-000000000002";
    const second = "00000000-0000-4000-8000-000000000003";
    expect(beginMailSend(key, draft, () => first)).toBe(first);
    expect(beginMailSend(key, { ...draft }, () => duplicate)).toBe(first);
    const edited = { ...draft, bcc: "private@example.test" };
    writeMailDraft(key, edited);
    expect(completeMailSend(key, draft)).toBe(false);
    expect(readMailDraft(key)).toBe(edited);
    expect(beginMailSend(key, edited, () => second)).toBe(second);
    expect(completeMailSend(key, edited)).toBe(true);
    expect(readMailDraft(key)).toBeUndefined();
  });

  it("drops only drafts that belong to the invalidated account", () => {
    writeMailDraft("test-cleared", emptyMailDraft("removed", "Draft"));
    const kept = emptyMailDraft("kept", "Other draft");
    writeMailDraft("test-retained", kept);
    dropMailDraftsForAccount("removed");
    expect(readMailDraft("test-cleared")).toBeUndefined();
    expect(readMailDraft("test-retained")).toBe(kept);
  });

  it("validates recipient lists for the native SMTP envelope", () => {
    expect(parseMailRecipients("first@example.com; second@example.org, third@example.net")).toEqual(
      ["first@example.com", "second@example.org", "third@example.net"],
    );
    expect(parseMailRecipients("first@example.com, invalid")).toBeNull();
    expect(parseMailRecipients("Üser@example.com")).toBeNull();
  });

  it("bounds selected files and encodes CID only for images still present in the message", async () => {
    const file = new File(["hi"], "test.png", { type: "image/png" });
    const first = { id: "first", inline: true, file };
    const second = { id: "second", inline: true, file };
    expect(mailFilesFit([first], [new File([new Uint8Array(MAX_MAIL_BYTES)], "big.dat")])).toBe(
      "bytes",
    );
    expect(mailFilesFit([], [new File([], `${"ö".repeat(100)}.txt`)])).toBe("filename");
    expect(
      mailFilesFit(
        [],
        Array.from({ length: 11 }, () => file),
      ),
    ).toBe("count");
    const draft = emptyMailDraft("first");
    draft.files = [first, second];
    draft.content.inlineIds = ["first"];
    await expect(encodeMailFiles(draft)).resolves.toEqual([
      { filename: "test.png", contentType: "image/png", base64: "aGk=", contentId: "first" },
      { filename: "test.png", contentType: "image/png", base64: "aGk=" },
    ]);
  });
});
