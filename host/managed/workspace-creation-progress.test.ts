import { expect, it } from "vitest";
import { HostDomainRefusalError } from "../domains/context";
import { createWorkspaceCreationProgress } from "./workspace-creation-progress";

it("refuses unknown or foreign progress ids with a retryable domain refusal", () => {
  const registry = createWorkspaceCreationProgress();
  let caught: unknown;
  try {
    registry.get("missing", "device-a");
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(HostDomainRefusalError);
  expect(caught).toMatchObject({
    code: "CONTEXT_CHANGED",
    category: "conflict",
    retryable: true,
    delivery: "not-sent",
    message: "Workspace creation progress not found",
  });

  registry.bindOwner("p1", "device-a");
  registry.create("p1");
  expect(() => registry.get("p1", "device-b")).toThrow(HostDomainRefusalError);
  expect(() => registry.cancel("p1", "device-b")).toThrow(HostDomainRefusalError);
  expect(registry.get("p1", "device-a").phase).toBe("running");
});
