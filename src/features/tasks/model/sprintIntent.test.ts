import { expect, it } from "vitest";
import { sprintIntentFailureText } from "./sprintIntent";

it("names why a task could not join the sprint it was created for", () => {
  expect(sprintIntentFailureText("sprint_missing")).toBe(
    "Couldn't add to sprint: The sprint no longer exists",
  );
  expect(sprintIntentFailureText("sprint_closed")).toBe(
    "Couldn't add to sprint: The sprint is closed",
  );
  expect(sprintIntentFailureText("project_outside")).toBe(
    "Couldn't add to sprint: The project is not in this sprint",
  );
});
