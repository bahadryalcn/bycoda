// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setConnectionErrorGate } from "../../../shared/ui/connectionErrorGate";
import { AgentTranscript } from "./AgentTranscript";
import type { Block } from "../model/session";

async function withTranscript(
  run: (root: ReturnType<typeof createRoot>, container: HTMLElement) => Promise<void>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await run(root, container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
}

const preview = (bytes: number): Block => ({
  id: "large",
  role: "assistant",
  text: "Output preview",
  remoteContent: { revision: 9, bytes },
});

it("loads a shortened block by itself when it is shown and drops the control after expansion", () =>
  withTranscript(async (root, container) => {
    const load = vi.fn();
    await act(async () =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [preview(180000)],
          busy: false,
          onLoadRemoteBlock: load,
        }),
      ),
    );
    expect(load).toHaveBeenCalledExactlyOnceWith("large", 9);
    await act(async () =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [{ id: "large", role: "assistant", text: "Full output" }],
          busy: false,
          onLoadRemoteBlock: load,
        }),
      ),
    );
    expect(container.textContent).toContain("Full output");
    expect(container.textContent).not.toContain("Load full output");
  }));

it("waits for a click before loading a very large block", () =>
  withTranscript(async (root, container) => {
    const load = vi.fn();
    await act(async () =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [preview(2 * 1024 * 1024)],
          busy: false,
          onLoadRemoteBlock: load,
        }),
      ),
    );
    expect(load).not.toHaveBeenCalled();
    const button = [...container.querySelectorAll("button")].find((candidate) =>
      candidate.textContent?.includes("Load full output"),
    );
    await act(async () => button!.click());
    expect(load).toHaveBeenCalledExactlyOnceWith("large", 9);
  }));

it("shows Retry after a failed automatic load instead of trying again", () =>
  withTranscript(async (root, container) => {
    const load = vi.fn().mockRejectedValue(new Error("offline"));
    const render = () =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [preview(4096)],
          busy: false,
          onLoadRemoteBlock: load,
        }),
      );
    await act(async () => render());
    await act(async () => render());
    expect(load).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Retry");
  }));

it("keeps a large tool block folded without a Load button and loads it when expanded, with pending and inline Retry states", () =>
  withTranscript(async (root, container) => {
    let rejectFirst!: (reason: Error) => void;
    const load = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValueOnce(undefined);
    const toolPreview: Block = {
      id: "tool-big",
      role: "tool",
      text: "npm test",
      tool: {
        callId: "c1",
        title: "npm test",
        kind: "execute",
        status: "completed",
        output: "Preview line…",
        outputTruncated: true,
      },
      remoteContent: { revision: 12, bytes: 250_000 },
    };
    const renderWith = (block: Block) =>
      act(async () =>
        root.render(
          createElement(AgentTranscript, {
            blocks: [{ id: "u1", role: "user", text: "Run tests" }, block],
            busy: false,
            onLoadRemoteBlock: load,
          }),
        ),
      );
    await renderWith(toolPreview);
    expect(load).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Load full output");

    // Expand the folded tool row disclosure (<summary>) to inspect its output.
    const toggle = [...container.querySelectorAll<HTMLElement>("summary")].find((candidate) =>
      candidate.getAttribute("aria-label")?.includes("Show output"),
    );
    expect(toggle).toBeDefined();
    await act(async () => toggle!.click());
    expect(load).toHaveBeenCalledExactlyOnceWith("tool-big", 12);
    const loading = () =>
      container.querySelector('[role="status"][aria-label="Loading full output…"]');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(loading()).not.toBeNull();
    });
    expect(container.textContent).toContain("Preview line…");

    // On failure, keep the summary visible, disclose the rejection reason in Details, and offer Retry.
    await act(async () => {
      rejectFirst(new Error("Block exceeds transport limit"));
    });
    expect(container.textContent).toContain("Could not load the full output.");
    expect(container.textContent).toContain("Preview line…");
    const detailsButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === "Details",
    );
    expect(detailsButton).toBeDefined();
    await act(async () => detailsButton!.click());
    expect(document.body.textContent).toContain("Block exceeds transport limit");
    const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith("tool-big", 12);

    // Once the Host replaces the preview with the full block, show full output without notices.
    await renderWith({
      ...toolPreview,
      tool: { ...toolPreview.tool, output: "Full test log output", outputTruncated: undefined },
      remoteContent: undefined,
    });
    expect(container.textContent).toContain("Full test log output");
    expect(container.textContent).not.toContain("Could not load the full output.");
    expect(loading()).toBeNull();
  }));

it("discloses transcript load reasons across cull/remount, clears on retry success, and keeps Retry under central connection feedback", () =>
  withTranscript(async (root, container) => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "Read failed for alice@example.com at https://alice:topsecret@host.example/rpc?token=tok-99 (/Users/alice/repo/out.log)",
        ),
      )
      .mockResolvedValueOnce(undefined);
    const largeBlock = preview(2 * 1024 * 1024);
    const renderBlocks = (blocks: Block[]) =>
      act(async () =>
        root.render(
          createElement(AgentTranscript, {
            blocks,
            busy: false,
            onLoadRemoteBlock: load,
          }),
        ),
      );
    const button = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
        candidate.textContent?.includes(label),
      );

    await renderBlocks([largeBlock]);
    await act(async () => button("Load full output")!.click());
    expect(container.textContent).toContain("Could not load the full output.");
    expect(button("Details")).toBeDefined();
    await act(async () => button("Details")!.click());
    expect(document.body.textContent).toContain("<email>");
    expect(document.body.textContent).toContain("https://<redacted>@host.example/rpc?token …");
    expect(document.body.textContent).toContain("/Users/<user>/repo/out.log");
    expect(document.body.textContent).not.toContain("alice@example.com");
    expect(document.body.textContent).not.toContain("topsecret");
    expect(document.body.textContent).not.toContain("tok-99");
    expect(document.body.textContent).not.toContain("/Users/alice/");

    // Cull and remount the same block revision within the same transcript: masked reason survives in cache.
    await renderBlocks([]);
    await renderBlocks([largeBlock]);
    expect(container.textContent).toContain("Could not load the full output.");
    expect(button("Details")).toBeDefined();
    await act(async () => button("Details")!.click());
    expect(document.body.textContent).toContain("<email>");
    expect(document.body.textContent).toContain("https://<redacted>@host.example/rpc?token …");
    expect(document.body.textContent).toContain("/Users/<user>/repo/out.log");
    expect(document.body.textContent).not.toContain("alice@example.com");
    expect(document.body.textContent).not.toContain("topsecret");
    expect(document.body.textContent).not.toContain("tok-99");
    expect(document.body.textContent).not.toContain("/Users/alice/");

    // Central connection gate hides InlineError, while Retry stays accessible.
    try {
      await act(async () => setConnectionErrorGate(() => true));
      expect(container.textContent).not.toContain("Could not load the full output.");
      expect(button("Retry")).toBeDefined();
    } finally {
      await act(async () => setConnectionErrorGate(null));
    }

    // Successful Retry clears the failure notice and Details.
    await act(async () => button("Retry")!.click());
    expect(load).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("Could not load the full output.");
    expect(button("Details")).toBeUndefined();
  }));
