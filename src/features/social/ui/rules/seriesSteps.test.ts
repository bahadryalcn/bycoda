import { expect, it } from "vitest";
import {
  newSeriesStep,
  seriesSenders,
  seriesStepDraft,
  seriesStepOf,
  seriesStepProblem,
  type SeriesStepDraft,
} from "./seriesSteps";
import { account, email, series } from "./rulesTestKit";

const open = [
  { operation: "message.start", status: "available" },
  { operation: "comment", status: "available" },
] as const;
const senders = seriesSenders({
  accounts: [
    account(),
    account({ id: "tg", name: "Channel", platform: "telegram" }),
    account({ id: "wa", name: "Phone", platform: "whatsapp", connection: "browser" }),
    account({ id: "yt", name: "Videos", platform: "youtube" }),
    account({ id: "off", name: "Old", connected: false }),
  ],
  emails: [email(), email({ id: "m2", name: "Bare", unsubscribeUrl: undefined })],
  capabilities: {
    a1: open,
    tg: open,
    wa: open,
    yt: [{ operation: "publish", status: "available" }],
  },
});
const step = (patch: Partial<SeriesStepDraft> = {}): SeriesStepDraft => ({
  ...newSeriesStep(senders[0], 0),
  text: "Hello",
  ...patch,
});

it("offers each account only the ways the Host accepts from it", () => {
  expect(senders.map(({ id, channels, issue }) => [id, channels, issue])).toEqual([
    ["a1", ["dm", "comment", "mention"], undefined],
    ["tg", ["telegram", "comment", "mention"], undefined],
    ["wa", ["whatsapp", "comment", "mention"], "A personal WhatsApp account cannot send a series."],
    ["yt", [], "This account cannot start messages or comment."],
    ["off", ["dm", "comment", "mention"], "This account is disconnected."],
    ["m1", ["email"], undefined],
    ["m2", ["email"], "Add an unsubscribe link to this email account first."],
  ]);
});

it("names the first thing a message still needs", () => {
  const problem = (patch: Partial<SeriesStepDraft>) => seriesStepProblem(step(patch), senders);
  expect(problem({})).toBeUndefined();
  expect(problem({ accountId: "" })).toBe("Choose the account that sends the message.");
  expect(problem({ accountId: "m2", channel: "email" })).toBe(
    "Add an unsubscribe link to this email account first.",
  );
  expect(problem({ channel: "telegram" })).toBe("Studio cannot send it this way.");
  expect(problem({ accountId: "m1", channel: "email" })).toBe("Write the subject.");
  expect(problem({ text: "  " })).toBe("Write the message.");
  expect(problem({ delayHours: "720" })).toBeUndefined();
  for (const delayHours of ["721", "-1", "", "soon"])
    expect(problem({ delayHours }), delayHours).toBe("Enter a wait between 0 and 720 hours.");
});

it("stores an email as the subject line and body the Host reads", () => {
  const saved = seriesStepOf(
    step({ accountId: "m1", channel: "email", subject: " News ", text: "Hello\nthere " }),
  );
  expect(saved.template).toBe("Subject: News\n\nHello\nthere");
  expect(seriesStepDraft(saved)).toMatchObject({ subject: "News", text: "Hello\nthere" });
});

it("sends the main text too once there are other versions", () => {
  const saved = seriesStepOf(
    step({
      text: "One ",
      variants: [
        { id: "v2", text: " Two" },
        { id: "v3", text: " " },
      ],
    }),
  );
  // The Host picks among the versions only, so a main text outside them would never go out.
  expect(saved.variants).toEqual([
    { id: "main", text: "One" },
    { id: "v2", text: "Two" },
  ]);
  expect(seriesStepDraft(saved)).toMatchObject({
    text: "One",
    variants: [{ id: "v2", text: "Two" }],
  });
  expect(seriesStepOf(step()).variants).toBeUndefined();
});

it("starts the next message from the same account and way", () => {
  expect(newSeriesStep(senders[0], 48, "comment")).toMatchObject({
    accountId: "a1",
    channel: "comment",
    delayHours: "48",
  });
  expect(newSeriesStep(senders[1], 48, "dm").channel).toBe("telegram");
  expect(seriesStepDraft(series().steps[0])).toMatchObject({ accountId: "a1", delayHours: "0" });
});
