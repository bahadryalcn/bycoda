import { expect, it } from "vitest";
import { openRequestSummary, requestLabel, type OpenRequests } from "./open-requests";

it("labels a request by its route without the parts that can carry a credential", () => {
  expect(requestLabel("POST", "/rpc")).toBe("POST /rpc");
  expect(requestLabel("GET", "/mcp/9f3aSecret?token=abc")).toBe("GET /mcp");
  expect(requestLabel("GET", "/oauth?code=secret")).toBe("GET /oauth");
  expect(requestLabel("GET", "/9f3aSecretToken")).toBe("GET other");
  expect(requestLabel("GET", `/${"a".repeat(64)}`)).toBe("GET other");
});

it("names the oldest open requests first and counts the rest", () => {
  const requests: OpenRequests = new Map();
  for (let index = 6; index >= 0; index--)
    requests.set(new Promise(() => {}), { label: `POST /r-${index}`, startedAt: index * 10 });
  expect(openRequestSummary(requests, () => 100)).toBe(
    "POST /r-0 100ms, POST /r-1 90ms, POST /r-2 80ms, POST /r-3 70ms, POST /r-4 60ms, 2 more",
  );
  expect(openRequestSummary(new Map())).toBe("");
});
