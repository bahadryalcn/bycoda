import { describe, expect, it } from "vitest";
import { consumeWorkCommand, readCrewCommand, WORK_COMMANDS } from "./workCommands";

describe("Work commands", () => {
  it("keeps provider goals and ordinary slash text unchanged", () => {
    for (const value of ["/goal build this", "Discuss /epic", "/epics list"])
      expect(consumeWorkCommand(value)).toBeNull();
    expect(WORK_COMMANDS.map((item) => item.name)).toEqual(["epic", "crew", "automation"]);
  });
  it("creates an Epic through the existing approved planner", () => {
    expect(consumeWorkCommand("/EPIC build a report")?.prompt).toContain("epics.create");
    expect(consumeWorkCommand("/epic ")).toMatchObject({ request: "", prompt: "" });
  });
  it("retains exact quoted Crew identity and request text", () => {
    expect(consumeWorkCommand('/crew:"Mobile team" Fix the layout')).toMatchObject({
      name: "crew",
      crew: "Mobile team",
      request: "Fix the layout",
    });
    expect(readCrewCommand("/crew:review audit")).toEqual({ crew: "review", request: "audit" });
    expect(readCrewCommand("/crew:review")).toEqual({ crew: "review", request: "" });
    for (const text of ["/crew", "/crew:", "/crew review audit", '/crew:"" audit'])
      expect(readCrewCommand(text)).toEqual({ request: "" });
    expect(readCrewCommand("/crews list")).toBeNull();
    expect(readCrewCommand("Use /crew:review")).toBeNull();
    expect(readCrewCommand("\n  /crew:review audit")).toEqual({ crew: "review", request: "audit" });
    for (const code of ["    /crew:review audit", "\n\t/crew:review audit", "~~~\n/crew:review a"])
      expect(readCrewCommand(code)).toBeNull();
  });
  it("never asks the model to start the crew, which the Host does", () => {
    const prompt = consumeWorkCommand("/crew:Review audit")?.prompt;
    expect(prompt).toContain("do not start or message a crew");
    // A leading slash would run a skill with the same name.
    expect(prompt).not.toContain("/crew:Review");
  });
  it("leaves automation creation to the typed owner confirmation, never a delegated prompt", () => {
    const command = consumeWorkCommand("/automation every day at 11 send the weather");
    expect(command).toMatchObject({
      name: "automation",
      request: "every day at 11 send the weather",
      prompt: "",
    });
  });
});
