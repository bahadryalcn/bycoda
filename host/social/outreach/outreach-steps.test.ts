import { expect, it, vi } from "vitest";
import type { SequenceStep } from "../../../src/features/social/model/outreach";
import type { SocialPerson } from "../../../src/features/social/model/audience";
import { composeText, type StepContext } from "./outreach-steps";

const step = { id: "s", channel: "email", accountId: "mail-1", personalize: true } as SequenceStep;
const person = { id: "p", name: "Ada" } as SocialPerson;

it("asks the injected model, naming the sending account, when a step personalises", async () => {
  const personalize = vi.fn(async () => '{"text":"Hello Ada, a tailored note."}');
  const ctx = { personalize } as unknown as StepContext;
  const text = await composeText(ctx, step, "No placeholder here", person, undefined, "");
  expect(text).toBe("Hello Ada, a tailored note.");
  expect(personalize).toHaveBeenCalledWith(expect.any(String), expect.anything(), "mail-1");
});

it("fails a placeholder-free template when no model is available", async () => {
  await expect(
    composeText({} as StepContext, step, "No placeholder here", person, undefined, ""),
  ).rejects.toThrow("Personalization is unavailable");
});
