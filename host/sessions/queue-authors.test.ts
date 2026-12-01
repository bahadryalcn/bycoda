import { afterEach, describe, expect, it } from "vitest";
import { MESSAGE_AUTHORS } from "../../src/features/sessions/model/messageAuthors.test-support";
import type { SessionMessageAuthor } from "../../src/features/sessions/model/session";
import { getHostRpcMethod, QueuedMessageSchema } from "../../src/shared/model/host-contracts";
import { cleanups, setup } from "../engine-support/engine.test-support";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const row = (id: string, author?: SessionMessageAuthor) => ({
  id,
  text: "Check the shop",
  attachments: [],
  ...(author ? { author } : {}),
});

describe.each(MESSAGE_AUTHORS.map((author) => [author.kind, author] as const))(
  "a row whose author is %s",
  (_kind, author) => {
    it("passes the queue contract unchanged", () => {
      expect(QueuedMessageSchema.parse(row("row", author))).toEqual(row("row", author));
      const { kind, ...rest } = author;
      for (const damaged of [{ ...author, extra: true }, rest, { kind }])
        expect(QueuedMessageSchema.safeParse({ ...row("row"), author: damaged }).success).toBe(
          false,
        );
    });

    it("is stored, read and sent back by a client with its exact author", async () => {
      const { queues, id } = await setup();
      const result = getHostRpcMethod("sessions.queue.get")!.resultSchema;
      await queues.park(id, undefined, row("agent", author));
      const read = async () =>
        result.parse(await queues.serve("get", id, "desktop:a", { leaseAware: true })) as Awaited<
          ReturnType<typeof queues.get>
        >;
      const before = await read();
      expect(before.messages).toEqual([row("agent", author)]);

      const after = { ...before, messages: [...before.messages, row("owner")] };
      const change = { leaseAware: true };
      await queues.serve("change", id, "desktop:a", change, { before, after });
      expect((await read()).messages).toEqual([row("agent", author), row("owner")]);

      // A client can neither take the author off nor change the text under it.
      const current = await read();
      for (const edited of [row("agent"), { ...row("agent", author), text: "Changed" }])
        await expect(
          queues.serve("change", id, "desktop:a", change, {
            before: current,
            after: { ...current, messages: [edited, row("owner")] },
          }),
        ).rejects.toThrow("cannot be edited");

      await queues.serve("change", id, "desktop:a", change, {
        before: current,
        after: { ...current, messages: [row("owner")] },
      });
      expect((await read()).messages).toEqual([row("owner")]);
    });
  },
);
