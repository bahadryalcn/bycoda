import { expect, it } from "vitest";
import { IdentifierSchema } from "../../model/host-contracts/schemas";
import { appRequestCommandId, isAppRequestId } from "./appRequestId";
import { newRequestId, requestIssuedAt } from "./requestId";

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

it("tells a request's id from every other id", async () => {
  expect(isAppRequestId(await appRequestCommandId("chat", "r"))).toBe(true);
  expect(isAppRequestId(newRequestId())).toBe(false);
  expect(isAppRequestId("request-1")).toBe(false);
  expect(isAppRequestId(undefined)).toBe(false);
});
