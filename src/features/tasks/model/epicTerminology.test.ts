import { describe, expect, it } from "vitest";
import en from "../../../shared/i18n/locales/en.json";
import tr from "../../../shared/i18n/locales/tr.json";

describe("planned work terminology", () => {
  it("names planned goals Epics and a sprint's goal its focus", () => {
    expect(en.Epics).toBe("Epics");
    expect(tr.Epics).toBe("Epicler");
    expect(en["Codex Goal"]).toBe("Codex Goal");
    expect(tr["Codex Goal"]).toBe("Codex Goal");
    expect(en["Sprint focus"]).toBe("Sprint focus");
    expect(tr["Sprint focus"]).toBe("Sprint odağı");
    expect(en).not.toHaveProperty("Sprint goal");
  });

  it("names the Work tool and its tabs", () => {
    expect(en.Work).toBe("Work");
    expect(tr.Work).toBe("İş");
    expect(tr.Repeats).toBe("Tekrarlar");
    expect(tr.Sprints).toBe("Sprintler");
  });
});
