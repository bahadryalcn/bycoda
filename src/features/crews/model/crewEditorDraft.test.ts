import { expect, it } from "vitest";
import type { ProjectCrews } from "./crewClient";
import { forgetCrewDraft, initialCrewDraft, rememberCrewDraft } from "./crewEditorDraft";

it("resumes new, scope copy and recovery drafts independently after close", () => {
  const data = {
    project: { id: "p" },
    agents: [],
    definitions: [{ id: "source", name: "Team", projectId: "p", agents: [], updatedAt: 1 }],
  } as unknown as ProjectCrews;
  const create = { createScope: "project" as const };
  const copy = { copyOf: { crewId: "source", scope: "global" as const } };
  const open = (focus: Parameters<typeof initialCrewDraft>[2]) =>
    initialCrewDraft(data, "p", focus)!;
  const original = { ...open(create), name: "A", projectId: undefined };
  rememberCrewDraft("p", original, data.definitions);
  expect.soft(open(create)).toEqual(original);
  const duplicate = { ...open(copy), name: "B" };
  rememberCrewDraft("p", duplicate, data.definitions, copy.copyOf);
  expect.soft(open(copy)).toEqual(duplicate);
  const recovery = { ...duplicate, id: "fresh", name: "C" };
  rememberCrewDraft("p", recovery, data.definitions, undefined, "source");
  expect.soft(open({ crewId: "source" })).toEqual(recovery);
  forgetCrewDraft("p", duplicate.id);
  expect(open(copy).id).not.toEqual(duplicate.id);
  expect(open(create)).toEqual(original);
});
