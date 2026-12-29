import { expect, it } from "vitest";
import { publishPayload } from "./publishPayload";
it("keeps the exact publish job fields, order and absence across platforms", () => {
  const base = {
    text: "post",
    media: [],
    accountId: "a",
    scheduledAt: 1,
    factIds: [],
    firstComment: "follow up",
  };
  const keys = [
    "text",
    "media",
    "link",
    "youtube",
    "tiktok",
    "snapchat",
    "facebook",
    "instagram",
    "x",
    "linkedinFormat",
    "reddit",
    "pinterest",
  ];
  for (const key of ["", ...keys.slice(2)]) {
    const extra = key ? { [key]: key === "link" ? "https://demo.test" : { field: key } } : {};
    const payload = publishPayload({ ...base, ...extra });
    const expected = {
      text: "post",
      media: [],
      link: undefined,
      youtube: undefined,
      tiktok: undefined,
      snapchat: undefined,
      facebook: undefined,
      instagram: undefined,
      linkedinFormat: undefined,
      ...extra,
    };
    expect(payload).toStrictEqual(expected);
    expect(Object.keys(payload)).toEqual(
      keys.filter((k) => Object.prototype.hasOwnProperty.call(expected, k)),
    );
  }
});
