import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { DELEGATION_PARENT_KEY } from "../../src/shared/model/host-contracts/delegation";
import { HostDomainRefusalError } from "../domains/context";
import { HostStore } from "../store";
import { isOperatorMessage, readOperatorMessage } from "./operator-access";

let store: HostStore;
beforeEach(() => {
  store = new HostStore(":memory:");
});
afterEach(() => store.close());

function chat(patch: Record<string, unknown> = {}, session: Record<string, unknown> = {}) {
  return {
    projectId: "shop",
    revision: 4,
    status: "running",
    runId: "run",
    ...patch,
    session: { id: "chat", runtimeMode: "auto", modelSettings: {}, blocks: [], ...session },
  } as unknown as HostSession;
}
const read = (text: string, intent?: string, value = chat()) =>
  readOperatorMessage(store, value, text, intent);

it("reads the command, its alias and a request without text", async () => {
  expect((await read("/operator sort the chats"))?.text).toBe("sort the chats");
  expect((await read("/bycoda list notes", "default"))?.text).toBe("list notes");
  expect((await read("/operator"))?.text).toMatch(/Explain what you can do/);
  expect((await read("/operator     @crews:docs Go \n"))?.text).toBe("    @crews:docs Go");
  expect((await read("/operator\n    @crews:docs"))?.text).toBe("    @crews:docs");
  expect(await read("please use /operator")).toBeUndefined();
  expect(await read("/operators")).toBeUndefined();
  // The skill reader must not find a command in the added context.
  expect((await read("/operator x"))?.context).not.toMatch(/(^|\s)[/$][A-Za-z0-9]/);
  expect(isOperatorMessage("/operator x")).toBe(true);
  expect(isOperatorMessage("x /operator")).toBe(false);
});

it("refuses other modes, other commands and chats that other work owns", async () => {
  for (const intent of ["plan", "build", "orchestrate"])
    await expect(read("/operator go", intent)).rejects.toThrow(HostDomainRefusalError);
  for (const command of ["/review", "/goal ship it", "/task Fix it", "/crew:review x", "$skill"])
    await expect(read(`/operator ${command}`)).rejects.toThrow("another command");
  for (const value of [
    chat({ managedBy: { assistant: true } }),
    chat({}, { managedBy: { assistant: true } }),
    chat({}, { modelSettings: { [DELEGATION_PARENT_KEY]: "{}" } }),
  ])
    await expect(read("/operator go", undefined, value)).rejects.toThrow("your own chats");
});
