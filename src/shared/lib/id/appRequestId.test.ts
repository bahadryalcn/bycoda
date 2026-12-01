import { expect, it } from "vitest";
import { IdentifierSchema } from "../../model/host-contracts/schemas";
import { appRequestCommandId } from "./appRequestId";
import { requestIssuedAt } from "./requestId";

it("gives one request to one conversation one Host command id that never expires", async () => {
  const id = await appRequestCommandId("chat", "r".repeat(512));
  expect(await appRequestCommandId("chat", "r".repeat(512))).toBe(id);
  expect(await appRequestCommandId("other", "r".repeat(512))).not.toBe(id);
  expect(await appRequestCommandId("chat", "r")).not.toBe(id);
  // The Host's command parser takes at most 128 characters.
  expect(id.length).toBeLessThanOrEqual(128);
  expect(IdentifierSchema.parse(id)).toBe(id);
  expect(requestIssuedAt(id)).toBeUndefined();
});
