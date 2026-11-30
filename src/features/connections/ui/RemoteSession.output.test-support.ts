import { act } from "react";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { HostSession } from "../model/protocol";
import type { RemoteSessionOverrides } from "./RemoteSession";

/** Registers output coverage against the existing RemoteSession integration fixture. */
export function outputTest(
  seed: () => void,
  readHost: () => HostSession,
  writeHost: (next: HostSession) => void,
  render: () => Promise<void>,
  readOverrides: () => RemoteSessionOverrides,
) {
  it("propagates full-output failures to the requesting control and preserves the remote summary for retry", async () => {
    seed();
    const host = readHost();
    const summary = {
      ...host.session.blocks[1],
      remoteContent: { revision: host.revision, bytes: 9000 },
    };
    host.session.blocks = [summary];
    const full = { ...summary, remoteContent: undefined, text: "Full output" };
    const loaded = { ...host, session: { ...host.session, blocks: [full] } };
    const wire = vi.mocked(invoke).getMockImplementation()!;
    let failed = true;
    vi.mocked(invoke).mockImplementation(async (command, input) => {
      if (
        command === "remote_request" &&
        (input as { method?: string }).method === "sessions.block"
      ) {
        if (failed) throw new Error("Block read unavailable");
        return { kind: "snapshot", value: loaded };
      }
      return wire(command, input);
    });
    await render();
    await act(async () => {
      await expect(
        readOverrides().onLoadRemoteBlock!(summary.id, summary.remoteContent.revision),
      ).rejects.toThrow("Block read unavailable");
    });
    expect(readOverrides().remoteHistoryError).toContain("Block read unavailable");
    expect(readOverrides().session?.blocks[0].remoteContent).toEqual(summary.remoteContent);
    failed = false;
    await act(async () =>
      readOverrides().onLoadRemoteBlock!(summary.id, summary.remoteContent.revision),
    );
    expect(readOverrides().session?.blocks[0].remoteContent).toBeUndefined();
    expect(readOverrides().session?.blocks[0].text).toBe("Full output");
  });

  it.each([
    ["shows the full output of an unchanged block while the turn keeps writing", false],
    ["drops a full output that its block has since replaced", true],
  ])("%s", async (_name, blockChanged) => {
    seed();
    const host = readHost();
    const summary = {
      ...host.session.blocks[1],
      remoteContent: { revision: host.revision, bytes: 9000 },
    };
    const opened = { ...host, session: { ...host.session, blocks: [summary] } };
    writeHost(opened);
    const full = { ...summary, remoteContent: undefined, text: "Full output" };
    const wire = vi.mocked(invoke).getMockImplementation()!;
    let reply!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation(async (command, input) =>
      command === "remote_request" && (input as { method?: string }).method === "sessions.block"
        ? new Promise((resolve) => {
            reply = resolve;
          })
        : wire(command, input),
    );
    await render();
    let reading!: Promise<unknown>;
    await act(async () => {
      reading = Promise.resolve(
        readOverrides().onLoadRemoteBlock!(summary.id, summary.remoteContent.revision),
      );
    });
    // The Host reads the block after the turn has already added to the conversation.
    const revision = opened.revision + 1;
    const current = blockChanged
      ? { ...summary, text: "Newer preview", remoteContent: { revision, bytes: 9100 } }
      : summary;
    const advanced: HostSession = {
      ...opened,
      revision,
      session: {
        ...opened.session,
        blocks: [current, { id: "next", role: "assistant", text: "More" }],
      },
    };
    writeHost(advanced);
    await vi.waitFor(() => expect(readOverrides().session?.blocks).toHaveLength(2), {
      timeout: 4_000,
    });
    await act(async () => {
      reply({
        kind: "snapshot",
        value: { ...advanced, session: { ...advanced.session, blocks: [full] } },
      });
      await reading;
    });
    expect(readOverrides().session?.blocks.map((block) => block.text)).toEqual([
      blockChanged ? "Newer preview" : "Full output",
      "More",
    ]);
  });
}
