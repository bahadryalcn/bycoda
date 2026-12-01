// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { orchestrator } from "../../../features/orchestration/model/orchestration";
import { newSession } from "../../../features/sessions/model/session";
import { getSessions, resetSessionsStore } from "../../../features/sessions/model/sessionsStore";
import { useOrchestrationActions } from "./useOrchestrationActions";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetSessionsStore([]);
});

it("starts neither the old engine nor a turn from an old proposal", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetSessionsStore([{ ...newSession("codex", "/repo"), id: "lead" }]);
  const startApproved = vi
    .spyOn(orchestrator, "startApproved")
    .mockResolvedValue(undefined as never);
  const onSubmit = vi.fn(() => true);
  let actions!: ReturnType<typeof useOrchestrationActions>["orchestrationActions"];
  function Harness() {
    actions = useOrchestrationActions({
      onOpenApprovalSession: async () => true,
      queueWorkerPanes: vi.fn(),
      onSubmit,
    }).orchestrationActions;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Harness)));
    await expect(actions.confirm()).rejects.toThrow(/cannot start/);
    await act(async () => actions.retry("lead"));
    expect(getSessions()[0].blocks).toMatchObject([
      { role: "system", text: expect.stringMatching(/cannot start/) },
    ]);
    expect(startApproved).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
