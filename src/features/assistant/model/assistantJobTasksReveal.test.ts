import { expect, it } from "vitest";
import type { AssistantJob } from "../../../shared/model/host-contracts/assistant";
import { assistantJobTasksEpic } from "./assistantJobTasksReveal";
const target = {
  jobId: "job",
  epicId: "assistant-job",
  projectId: "a",
  projectIds: ["a", "b"],
  environmentId: "host-a",
};
const job = {
  id: "job",
  kind: "project",
  epicId: "assistant-job",
  projectId: "a",
  projectIds: ["a", "b"],
} as AssistantJob;
const epic = {
  id: "assistant-job",
  leadProjectId: "a",
  projectIds: ["b", "a"],
  status: "cancelled",
};
const projects = [
  { id: "a", path: "/visible-a" },
  { id: "b", path: "/visible-b" },
];
it("opens the retained canonical epic independently of approval or execution status", () => {
  expect(assistantJobTasksEpic(target, "host-a", job, [epic], projects, () => true)).toBe(epic);
});
it("refuses a replacement Host even when every record ID is cloned", () => {
  expect(() => assistantJobTasksEpic(target, "host-b", job, [epic], projects, () => true)).toThrow(
    "unavailable",
  );
});
it.each([
  { name: "deleted job", job: undefined, epics: [epic] },
  { name: "replaced job", job: { ...job, id: "other" }, epics: [epic] },
  { name: "moved job", job: { ...job, projectId: "b" }, epics: [epic] },
  { name: "changed participants", job: { ...job, projectIds: ["a"] }, epics: [epic] },
  { name: "changed epic participants", job, epics: [{ ...epic, projectIds: ["a"] }] },
  { name: "changed lead", job, epics: [{ ...epic, leadProjectId: "b" }] },
  { name: "missing epic", job, epics: [] },
  { name: "quick job", job: { ...job, kind: "quick" as const }, epics: [epic] },
])("refuses $name without opening another retained task set", ({ job: actual, epics }) => {
  expect(() =>
    assistantJobTasksEpic(target, "host-a", actual, epics, projects, () => true),
  ).toThrow("unavailable");
});
it("rechecks every participant's live privacy state, including nonlead projects", () => {
  expect(() =>
    assistantJobTasksEpic(target, "host-a", job, [epic], projects, (path) => path !== "/visible-b"),
  ).toThrow("unavailable");
  expect(() =>
    assistantJobTasksEpic(target, "host-a", job, [epic], projects.slice(0, 1), () => true),
  ).toThrow("unavailable");
});
