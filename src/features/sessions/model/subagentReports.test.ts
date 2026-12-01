import { expect, it } from "vitest";
import type { QueuedMessage } from "./session";
import { isSubagentReport, rowsBesideReports } from "./subagentReports";

const row = (id: string, author?: object) =>
  ({ id, text: id, attachments: [], author }) as QueuedMessage;

it("tells a subagent report from a message somebody chose to send", () => {
  expect(isSubagentReport(row("a", { kind: "delegation" }))).toBe(true);
  expect(isSubagentReport(row("agent_message_1"))).toBe(true);
  // A deliberate `sessions.message` from another conversation or the assistant is not a report.
  expect(isSubagentReport(row("session_control_1"))).toBe(false);
  expect(isSubagentReport(row("a", { kind: "assistant", reason: "nudge" }))).toBe(false);
  expect(isSubagentReport(row("mine"))).toBe(false);
  expect(isSubagentReport(undefined)).toBe(false);
});

it("leaves out waiting reports, but keeps an unconfirmed one and every other message", () => {
  const notice = row("notice", { kind: "delegation" });
  const unconfirmed = { ...notice, id: "unconfirmed", deliveryUnknown: true as const };
  const mine = row("mine");
  const control = row("session_control_1");
  expect(rowsBesideReports([notice, row("agent_message_1")])).toEqual([]);
  expect(rowsBesideReports([notice, unconfirmed, mine, control])).toEqual([
    unconfirmed,
    mine,
    control,
  ]);
});
