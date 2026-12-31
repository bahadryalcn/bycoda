import { expect, it } from "vitest";
import { pairedAssistantDomain } from "./paired-assistant";

const message = (id: string, extra: object) => ({
  id,
  version: 1,
  createdAt: 1,
  updatedAt: 1,
  threadId: "room",
  role: "assistant",
  via: "text",
  text: id,
  jobIds: [],
  ...extra,
});
const unproven = { unverifiedToolContext: true };
function read(device: object | undefined, nothingConcealed: boolean) {
  const asked: unknown[] = [];
  const domain = pairedAssistantDomain({
    assistant: {
      request: async () => ({
        messages: [
          message("files", { ...unproven, visibilityProjectIds: [] }),
          message("mixed", { ...unproven, visibilityProjectIds: ["project"] }),
          // Its text was withdrawn, or nothing says where it came from.
          message("withdrawn", unproven),
          message("unmarked", {}),
        ],
      }),
    },
    engine: {
      store: {
        environmentId: "environment",
        db: { withAuthorization: (_check: unknown, work: () => unknown) => work() },
        deviceAuthorityByHash: async () => device,
      },
    },
    desktop: {
      live: {
        groupLock: { access: (principal: string) => (asked.push(principal), principal) },
        nothingConcealed: () => nothingConcealed,
      },
    },
  } as never);
  return domain(
    { op: "threads.messages", threadId: "room" },
    { principalId: "phone-hash", authorized: async () => true },
  ).then(({ messages }) => ({ messages: messages!, asked }));
}
/** The rule installed phones use: a list, and every project of it visible. */
const shown = (messages: Awaited<ReturnType<typeof read>>["messages"], visible: string[]) =>
  messages
    .filter((item) => item.projectIds?.every((id) => visible.includes(id)))
    .map(({ id }) => id);

it("keeps unproven answers readable on a phone while nothing is hidden for it", async () => {
  const { messages, asked } = await read({ kind: "phone", localDesktop: false }, true);
  expect(asked).toEqual(["phone-hash"]);
  expect(shown(messages, ["project"])).toEqual(["files", "mixed"]);
  expect(shown(messages, [])).toEqual(["files"]);
});
it("shows none of them on a phone while something is hidden", async () => {
  const { messages } = await read({ kind: "phone", localDesktop: false }, false);
  expect(shown(messages, ["project"])).toEqual([]);
});
it.each([{ kind: "desktop", localDesktop: true }, { kind: "desktop" }, undefined])(
  "leaves the decision to a desktop, which has its own (%o)",
  async (device) => {
    const { messages } = await read(device, true);
    expect(messages.every((item) => !item.projectIds)).toBe(true);
  },
);
