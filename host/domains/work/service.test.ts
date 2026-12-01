import { describe, expect, it, vi } from "vitest";
import { createHostWorkService } from "./service";
import { WORK_REQUEST_USED } from "../../../src/shared/model/host-contracts/work-draft";
import { WorkRequestUsedError } from "../../tasks/work-request";
import { HostDomainOutcomeError, type HostDomainContext } from "../context";

const context: HostDomainContext = { authorized: async () => true, principalId: "device" };
const draft = {
  requestId: "request-a",
  request: "Fix the login label.",
  projectIds: ["p"],
  shape: "task",
  when: { kind: "now" },
  execution: { harness: "claude", model: "claude:test", runtimeMode: "auto" },
  origin: { kind: "board" },
};

function service(authorized = true) {
  const compose = vi.fn(async (_draft: unknown) => ({ kind: "task" as const, id: "work-a" }));
  const work = createHostWorkService({
    withAuthorization: async (check, run) => {
      if (!(await check())) throw new Error("denied");
      return run();
    },
    compose,
    createdNothing: (error) => error instanceof WorkRequestUsedError,
  });
  return { work, compose, context: { ...context, authorized: async () => authorized } };
}

describe("work.compose wire layer", () => {
  it("parses the draft on the Host and routes it once", async () => {
    const { work, compose, context } = service();
    await expect(work.compose({ draft }, context)).resolves.toEqual({ kind: "task", id: "work-a" });
    expect(compose).toHaveBeenCalledTimes(1);
    expect(compose.mock.calls[0]?.[0]).toMatchObject({ executor: { kind: "agent" } });
  });

  it("refuses an invalid draft with its first reason and creates nothing", async () => {
    const { work, compose, context } = service();
    await expect(
      work.compose({ draft: { ...draft, projectIds: ["p", "q"] } }, context),
    ).rejects.toThrow("A task needs exactly one project.");
    await expect(work.compose({ draft, extra: true }, context)).rejects.toThrow();
    expect(compose).not.toHaveBeenCalled();
  });

  it("tells the client why a used request id made nothing, and hides any other error", async () => {
    const { work, compose, context } = service();
    compose.mockRejectedValueOnce(new WorkRequestUsedError("gone"));
    const refused = await work.compose({ draft }, context).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HostDomainOutcomeError);
    expect(refused).toMatchObject({ message: WORK_REQUEST_USED.gone, delivery: "not-sent" });

    compose.mockRejectedValueOnce(new Error("disk failed"));
    const failed = await work.compose({ draft }, context).catch((error: unknown) => error);
    expect(failed).not.toBeInstanceOf(HostDomainOutcomeError);
  });

  it("refuses without a live device grant", async () => {
    const { work, compose, context } = service(false);
    await expect(work.compose({ draft }, context)).rejects.toThrow();
    expect(compose).not.toHaveBeenCalled();
  });
});
