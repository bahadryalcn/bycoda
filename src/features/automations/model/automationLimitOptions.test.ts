import { expect, it } from "vitest";
import { EVENT_RUNS_PER_DAY } from "../../../shared/model/host-contracts/automations";
import { RUNS_PER_DAY_OPTIONS, runsPerDayOptions } from "./automationLimitOptions";

const none = (options: readonly { value: string; label: string }[]) =>
  options.find((option) => option.value === "0")?.label;

it("names the daily limit the Host applies to an event automation instead of no limit", () => {
  const event = { kind: "event", event: "task.created" } as const;
  expect(none(runsPerDayOptions({ hostTrigger: event }))).toBe(`Up to ${EVENT_RUNS_PER_DAY} a day`);
  // The Host gives a new plan one run a day when the owner chose none.
  expect(none(runsPerDayOptions({ hostTrigger: event }, true))).toBe("Up to 1 a day");
  expect(runsPerDayOptions({ hostTrigger: event }).map((option) => option.value)).toEqual(
    RUNS_PER_DAY_OPTIONS.map((option) => option.value),
  );
  expect(none(runsPerDayOptions({}))).toBe("No limit");
  expect(
    none(runsPerDayOptions({ hostTrigger: { kind: "continuous", minimumGapMinutes: 30 } })),
  ).toBe("No limit");
});
