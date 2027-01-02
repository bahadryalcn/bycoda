import { describe, expect, it } from "vitest";
import { runsPerDayOptions } from "./automationLimitOptions";

describe("runsPerDayOptions", () => {
  it("labels 0 as 1 a day for new repeating plans regardless of trigger kind (K13)", () => {
    expect(runsPerDayOptions({ hostTrigger: undefined }, false)[0]).toEqual({
      value: "0",
      label: "No limit",
    });
    expect(runsPerDayOptions({ hostTrigger: undefined }, true)[0]).toEqual({
      value: "0",
      label: "Up to 1 a day",
    });
    expect(
      runsPerDayOptions({ hostTrigger: { kind: "continuous", minimumGapMinutes: 30 } }, true)[0],
    ).toEqual({
      value: "0",
      label: "Up to 1 a day",
    });
    expect(
      runsPerDayOptions({ hostTrigger: { kind: "event", event: "task.finished" } }, false)[0],
    ).toEqual({
      value: "0",
      label: "Up to 20 a day",
    });
    expect(
      runsPerDayOptions({ hostTrigger: { kind: "event", event: "task.finished" } }, true)[0],
    ).toEqual({
      value: "0",
      label: "Up to 1 a day",
    });
  });
});
