import { expect, it, vi } from "vitest";
import {
  discardOwnerQuestionPresentation,
  saveOwnerQuestionPresentation,
  pendingOwnerQuestionPresentations,
  retryOwnerQuestionPresentation,
  OwnerQuestionPresentationPending,
} from "./assistantOwnerQuestionPresentations";
function fixture() {
  const values = new Map<string, string>(),
    storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
  const value = saveOwnerQuestionPresentation(storage, {
    format: 1,
    environmentId: "host",
    input: {
      op: "questions.present",
      threadId: "thread",
      ownerMessageId: "owner",
      contextProjectIds: ["p"],
      requestId: "stable-request",
      causalContextId: "captured-context",
      questions: [
        {
          prompt: "Which result?",
          multiSelect: false,
          allowCustom: false,
          options: [{ label: "Keep" }, { label: "Review" }],
        },
      ],
    },
  });
  return { storage, value };
}
it("retains exact presentation identity through unknown delivery and does not retry automatically", async () => {
  const f = fixture(),
    port = vi.fn(async () => {
      throw new Error("unknown delivery");
    });
  await expect(
    retryOwnerQuestionPresentation(f.value, f.storage, port, () => true),
  ).rejects.toBeInstanceOf(OwnerQuestionPresentationPending);
  expect(port).toHaveBeenCalledExactlyOnceWith(f.value.input, "host");
  expect(pendingOwnerQuestionPresentations(f.storage, "host")).toEqual([f.value]);
  expect(pendingOwnerQuestionPresentations(f.storage, "different-host")).toEqual([]);
});
it("drops the record and keeps the Host's reason when the Host refuses the question", async () => {
  const f = fixture(),
    refusal = new Error(
      "Host rejected request: Twenty owner decisions are already pending; resolve one before adding another.",
    ),
    port = vi.fn(async () => {
      throw refusal;
    });
  await expect(retryOwnerQuestionPresentation(f.value, f.storage, port, () => true)).rejects.toBe(
    refusal,
  );
  expect(pendingOwnerQuestionPresentations(f.storage, "host")).toEqual([]);
});
it("lets the owner discard a question that cannot be confirmed", () => {
  const f = fixture();
  discardOwnerQuestionPresentation(f.storage, f.value);
  expect(pendingOwnerQuestionPresentations(f.storage, "host")).toEqual([]);
});
it("refuses immutable identity changes and hidden contributors before another creation request", async () => {
  const f = fixture(),
    port = vi.fn();
  await expect(
    retryOwnerQuestionPresentation(f.value, f.storage, port, () => false),
  ).rejects.toThrow("visibility");
  expect(port).not.toHaveBeenCalled();
  expect(() =>
    saveOwnerQuestionPresentation(f.storage, {
      ...f.value,
      input: { ...f.value.input, ownerMessageId: "different-owner" },
    }),
  ).toThrow("draft could not be saved");
  expect(pendingOwnerQuestionPresentations(f.storage, "host")).toEqual([f.value]);
});
