import { expect, it } from "vitest";
import type { AssistantNotification } from "../../src/shared/model/host-contracts/assistant";
import { withoutHeardFollowedWork } from "./push-assistant";

const item = (id: string): AssistantNotification => ({
  id,
  kind: "job.done",
  title: "Title",
  body: "Body",
  createdAt: 1,
  eligible: true,
  deferredReason: null,
});

it("drops only followed-work items the live call already spoke", async () => {
  const asked: string[] = [];
  const kept = await withoutHeardFollowedWork(
    [item("tracked:session:a:done"), item("tracked:session:b:done"), item("reminder:1")],
    async (id) => {
      asked.push(id);
      return id === "tracked:session:a:done";
    },
  );
  expect(kept.map((entry) => entry.id)).toEqual(["tracked:session:b:done", "reminder:1"]);
  expect(asked).toEqual(["tracked:session:a:done", "tracked:session:b:done"]);
});
