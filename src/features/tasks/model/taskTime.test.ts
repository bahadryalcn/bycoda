import { afterEach, describe, expect, it } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import { formatTaskSpan, taskTimeLabel } from "./taskTime";

const MINUTE = 60_000;

afterEach(async () => {
  await setLanguagePreference("en");
});

describe("taskTime localization", () => {
  it("formats spans and status time labels through i18n in non-English locales", async () => {
    await setLanguagePreference("tr");
    expect(formatTaskSpan(12 * MINUTE)).toBe("12 dk");
    expect(formatTaskSpan(120 * MINUTE)).toBe("2 sa");
    expect(formatTaskSpan(185 * MINUTE)).toBe("3 sa 5 dk");

    const now = 31 * MINUTE;
    const base = { createdAt: MINUTE, updatedAt: MINUTE };
    expect(taskTimeLabel({ ...base, status: "running", startedAt: 19 * MINUTE }, now)).toContain(
      "12 dk",
    );
    expect(taskTimeLabel({ ...base, status: "queued" }, now)).toContain("30 dk");
    expect(taskTimeLabel({ ...base, status: "todo", createdAt: 26 * MINUTE }, now)).toContain(
      "5 dk",
    );
    expect(taskTimeLabel({ ...base, status: "review", completedAt: 26 * MINUTE }, now)).toContain(
      "5 dk",
    );
    expect(taskTimeLabel({ ...base, status: "blocked", completedAt: 30 * MINUTE }, now)).toContain(
      "1 dk",
    );
    expect(taskTimeLabel({ ...base, status: "verifying", updatedAt: 28 * MINUTE }, now)).toContain(
      "3 dk",
    );
  });

  it("uses clear English elapsed labels that do not collide with command execution text", async () => {
    await setLanguagePreference("en");
    const now = 31 * MINUTE;
    const base = { createdAt: MINUTE, updatedAt: MINUTE };
    expect(formatTaskSpan(-5)).toBe("under 1m");
    expect(formatTaskSpan(52 * 60 * MINUTE)).toBe("2d 4h");
    expect(formatTaskSpan(48 * 60 * MINUTE)).toBe("2d");
    expect(taskTimeLabel({ ...base, status: "todo", createdAt: 26 * MINUTE }, now)).toBe(
      "Added 5m ago",
    );
    expect(taskTimeLabel({ ...base, status: "queued" }, now)).toBe("Waiting 30m");
    expect(taskTimeLabel({ ...base, status: "running", startedAt: 19 * MINUTE }, now)).toBe(
      "Running for 12m",
    );
    expect(taskTimeLabel({ ...base, status: "verifying", updatedAt: 28 * MINUTE }, now)).toBe(
      "Verifying 3m",
    );
    expect(taskTimeLabel({ ...base, status: "review", completedAt: 26 * MINUTE }, now)).toBe(
      "Finished 5m ago",
    );
    expect(taskTimeLabel({ ...base, status: "blocked", completedAt: 30 * MINUTE }, now)).toBe(
      "Stopped 1m ago",
    );
  });
});
