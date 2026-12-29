import { beforeAll, describe, expect, it } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import { defaultProgram, type SocialProgram } from "./socialProgram";
import { localDateTimeInput, programConfigFromProgram } from "./socialProgramForm";

beforeAll(async () => {
  await setLanguagePreference("en");
});

describe("program form model", () => {
  it("strips identity and runtime state when loading a stored program into the form", () => {
    const program: SocialProgram = {
      ...defaultProgram("p", 1_000),
      id: "program",
      revision: 3,
      enabled: true,
      createdAt: 1,
      updatedAt: 2,
      executorId: "host",
      generationCount: 1,
      imageGenerationCount: 0,
      generationDay: "",
      dailyGenerationCount: 0,
      nextSequence: 4,
    };
    const config = programConfigFromProgram(program);
    expect(config).toEqual(defaultProgram("p", 1_000));
    expect(config).not.toHaveProperty("id");
    expect(config).not.toHaveProperty("revision");
  });

  it("formats device-local datetime-local values", () => {
    expect(localDateTimeInput(0)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });
});
