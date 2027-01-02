import { expect, it } from "vitest";
import { AUTOMATION_EVENTS } from "../../../shared/model/host-contracts/automations";
import { automationTemplates } from "./automationTemplates";
import { HOST_EVENTS, hostEventLabel, templateOffered } from "./hostEvents";

const FULL = [
  "automations.triggers.v1",
  "automations.events.v1",
  "automations.post-events.v1",
  "automations.project-scan",
];
const template = (id: string) => automationTemplates().find((entry) => entry.id === id)!;

it("names every event a Host reports", () => {
  expect(HOST_EVENTS.map((event) => event.value).sort()).toEqual([...AUTOMATION_EVENTS].sort());
  expect(hostEventLabel("github.pull_request_opened")).toBe("Pull request opened");
});

it("offers the templates whose event the Host runs and no other", () => {
  const all = automationTemplates();
  const offered = all.filter((entry) => templateOffered(entry, FULL, true));
  const hidden = all.filter((entry) => !offered.includes(entry));
  expect(hidden.map((entry) => entry.trigger.kind)).toEqual(["linear"]);
  expect(offered.map((entry) => entry.id)).toEqual(
    expect.arrayContaining([
      "review-pull-requests",
      "social-messages",
      "social-comments",
      "task-intake",
      "task-handoff",
      "task-blockers",
      "task-review",
      "autofix-github-issues",
      "project-scan",
    ]),
  );
});

it("offers an older Host only its own events, requires project-scan capability, and hides event templates without a project", () => {
  expect(templateOffered(template("task-blockers"), FULL.slice(0, 1), true)).toBe(true);
  expect(templateOffered(template("social-messages"), FULL.slice(0, 1), true)).toBe(false);
  expect(templateOffered(template("task-blockers"), [], true)).toBe(false);
  expect(templateOffered(template("social-messages"), FULL, false)).toBe(false);
  expect(templateOffered(template("project-scan"), FULL, false)).toBe(false);
  expect(templateOffered(template("project-scan"), ["automations"], true)).toBe(false);
  expect(templateOffered(template("project-scan"), ["automations.project-scan"], true)).toBe(true);
  expect(templateOffered(template("generate-docs"), [], false)).toBe(true);
});
