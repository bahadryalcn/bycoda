import { expect, it } from "vitest";
import { parseHostAutomation } from "./hostAutomations";
import {
  AUTOMATION_EVENTS,
  AutomationQuickActionSchema,
  AutomationSavePayloadSchema,
} from "../../../shared/model/host-contracts/automations";

const input = {
  id: "automation",
  projectId: "project",
  name: "Audit",
  prompt: "Audit",
  harness: "codex",
  model: "codex:model",
  modelSettings: {},
  runtimeMode: "auto",
  scheduleKind: "daily",
  time: "09:00",
  minute: 0,
  dayOfWeek: 1,
};
it("keeps legacy rows fixed and round-trips every routing choice and account", () => {
  expect(parseHostAutomation(input).modelChoice).toBeUndefined();
  for (const modelChoice of [
    { kind: "default" },
    { kind: "order" },
    { kind: "pool", poolId: "pool" },
    { kind: "fixed" },
  ]) {
    const value = { ...input, modelChoice, providerAccountId: "account" };
    expect(parseHostAutomation(value)).toMatchObject({ modelChoice, providerAccountId: "account" });
    expect(AutomationSavePayloadSchema.parse(value)).toMatchObject({
      modelChoice,
      providerAccountId: "account",
    });
  }
});
it.each([{ kind: "unknown" }, { kind: "pool" }, { kind: "fixed", target: {} }])(
  "rejects malformed choices %j",
  (modelChoice) => {
    expect(() => parseHostAutomation({ ...input, modelChoice })).toThrow();
  },
);
it.each(["", 1, "a".repeat(201)])("rejects malformed accounts %j", (providerAccountId) => {
  expect(() => parseHostAutomation({ ...input, providerAccountId })).toThrow();
});
it.each(AUTOMATION_EVENTS)("accepts the event trigger %s from the editor to the Host", (event) => {
  const trigger = { kind: "event", event };
  expect(parseHostAutomation({ ...input, trigger }).trigger).toEqual(trigger);
  expect(AutomationSavePayloadSchema.parse({ ...input, trigger }).trigger).toEqual(trigger);
});
it("rejects an event no Host reports", () => {
  for (const event of ["github.issue_closed", "linear.issue_created"])
    expect(() => parseHostAutomation({ ...input, trigger: { kind: "event", event } })).toThrow(
      "Invalid automation trigger",
    );
});
it("rejects an event trigger on an automation without a project", () => {
  const trigger = { kind: "event", event: "task.finished" };
  expect(parseHostAutomation({ ...input, trigger }).trigger).toEqual(trigger);
  for (const projectId of [undefined, ""])
    expect(() => parseHostAutomation({ ...input, projectId, trigger })).toThrow(
      "An event trigger needs a project.",
    );
});
it.each([
  { executor: { kind: "auto" } },
  { executor: { kind: "agent" } },
  { helpers: { mode: "off" } },
  { isolate: true },
  { isolate: false },
])("rejects task options %j on an automation without a project", (options) => {
  expect(() => parseHostAutomation({ ...input, ...options })).not.toThrow();
  for (const projectId of [undefined, ""])
    expect(() => parseHostAutomation({ ...input, ...options, projectId })).toThrow(
      "Who runs it, helpers and worktree need a project.",
    );
});
it("rejects a recipe whose crew step cannot run with the automation's settings", () => {
  const crew = { kind: "crew", crewDefinitionId: "crew" };
  const recipe = (executor?: unknown) => ({
    version: 1,
    steps: [{ id: "build", kind: "task", title: "Build", request: "Build it", executor }],
  });
  const value = { ...input, recipe: recipe(crew), isolate: true };
  expect(() => parseHostAutomation(value)).toThrow(
    "A crew works in the shared project folder. Turn off isolation or choose Agent.",
  );
  expect(parseHostAutomation({ ...value, isolate: false }).recipe?.steps).toHaveLength(1);
  expect(parseHostAutomation({ ...value, recipe: recipe() }).recipe?.steps).toHaveLength(1);
});
it("accepts an empty voice model and routed quick automation fields", () => {
  const value = {
    ...input,
    kind: "automation",
    model: "",
    modelChoice: { kind: "default" },
    providerAccountId: "account",
    maxRunMinutes: 0,
    maxRunsPerDay: 0,
    isolate: false,
    enabled: true,
  };
  const { id: _, ...action } = value;
  expect(AutomationQuickActionSchema.parse(action)).toMatchObject({
    modelChoice: { kind: "default" },
    providerAccountId: "account",
  });
});
it("checks a quick automation action with the main automation field rules, once included", () => {
  const { id: _, ...fields } = input;
  const action = {
    ...fields,
    kind: "automation",
    maxRunMinutes: 0,
    maxRunsPerDay: 0,
    isolate: false,
    enabled: true,
  };
  // The main automation keeps no separate 16 000 character prompt limit.
  const long = { ...action, prompt: "x".repeat(20_000) };
  expect(AutomationQuickActionSchema.parse(long).prompt).toHaveLength(20_000);
  expect(AutomationSavePayloadSchema.parse({ ...input, prompt: long.prompt }).prompt).toHaveLength(
    20_000,
  );
  const once = { ...action, scheduleKind: "once", runAt: 1_900_000_000_000 };
  expect(AutomationQuickActionSchema.parse(once)).toMatchObject({ scheduleKind: "once" });
  expect(() => AutomationQuickActionSchema.parse({ ...action, scheduleKind: "once" })).toThrow();
  expect(() => AutomationQuickActionSchema.parse({ ...action, runAt: 1 })).toThrow();
  expect(() => AutomationQuickActionSchema.parse({ ...action, prompt: "  " })).toThrow();
  expect(() => AutomationQuickActionSchema.parse({ ...action, maxRunsPerDay: 1001 })).toThrow();
});
