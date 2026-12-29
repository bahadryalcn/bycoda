// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const approval = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./useSshHttpProxyApproval", () => ({
  useSshHttpProxyApproval: () => ({ request: approval.request, dialog: null }),
}));
const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  open: vi.fn(),
  save: vi.fn(),
  listen: vi.fn(),
  listener: undefined as ((event: { payload: unknown }) => void) | undefined,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: native.open, save: native.save }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: native.listen,
}));
vi.mock("../../../shared/ui/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
}));
import { ServerFiles } from "./ServerFiles";
afterEach(() => {
  vi.clearAllMocks();
  // Queued one-shot results from a test must not leak into the next one.
  native.invoke.mockReset();
  approval.request.mockReset();
  vi.unstubAllGlobals();
});

const initialEntries = [
  { name: "folder", kind: "directory" },
  { name: "file.txt", kind: "file" },
  { name: "link", kind: "symlink" },
];
async function setup(
  recoveries?: unknown[],
  endpoint?: import("../model/serverInventory").SshEndpoint,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!native.listen.getMockImplementation())
    native.listen.mockImplementation(
      async (_: string, listener: (event: { payload: unknown }) => void) => {
        native.listener = listener;
        return () => {};
      },
    );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  // Opening the page lists the home directory; answer by command, not by call order.
  if (!native.invoke.getMockImplementation())
    native.invoke.mockImplementation(async (command: string) =>
      command === "ssh_sftp_recoveries" ? (recoveries ?? []) : initialEntries,
    );
  else if (recoveries) native.invoke.mockResolvedValueOnce(recoveries);
  await act(async () =>
    root.render(
      createElement(ServerFiles, { connectionId: "canonical-server", endpoint, onClose: vi.fn() }),
    ),
  );
  const button = (text: string) =>
    Array.from(host.querySelectorAll("button")).find((element) => element.textContent === text)!;
  const list = async () => {
    native.invoke.mockResolvedValueOnce([
      { name: "folder", kind: "directory" },
      { name: "file.txt", kind: "file" },
      { name: "link", kind: "symlink" },
    ]);
    await act(async () =>
      host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
  };
  return {
    host,
    button,
    list,
    cleanup: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

it("unsubscribes an SFTP listener whose registration finishes after unmount", async () => {
  let ready!: (release: () => void) => void;
  const release = vi.fn();
  native.listen.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        ready = resolve;
      }),
  );
  const context = await setup();
  await context.cleanup();
  await act(async () => {
    ready(release);
    await Promise.resolve();
  });
  expect(release).toHaveBeenCalledOnce();
});

it("lists the home directory on open without an Open button and keeps symlinks without download/follow controls", async () => {
  const context = await setup();
  try {
    expect(native.invoke).toHaveBeenCalledWith("ssh_sftp_recoveries", {
      connectionId: "canonical-server",
    });
    expect(native.invoke).not.toHaveBeenCalledWith("ssh_sftp_resume", expect.anything());
    expect(native.invoke).not.toHaveBeenCalledWith("ssh_sftp_download", expect.anything());
    expect(native.invoke).not.toHaveBeenCalledWith("ssh_sftp_upload", expect.anything());
    expect(
      Array.from(context.host.querySelectorAll("button")).some((el) => el.textContent === "Open"),
    ).toBe(false);
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_list",
      expect.objectContaining({ connectionId: "canonical-server", path: "." }),
    );
    expect(context.host.querySelector('[aria-label="Download file.txt"]')).not.toBeNull();
    expect(context.host.querySelector('[aria-label="Download link"]')).toBeNull();
    expect(context.host.querySelector('[aria-label="Symlink; not followed"]')).not.toBeNull();
  } finally {
    await context.cleanup();
  }
});

it("shows only real observed bytes for the current operation and ignores another operation", async () => {
  const context = await setup();
  let finish!: () => void;
  try {
    await context.list();
    native.save.mockResolvedValueOnce("C:/Downloads/new-file.txt");
    native.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () =>
      context.host.querySelector<HTMLButtonElement>('[aria-label="Download file.txt"]')!.click(),
    );
    const call = native.invoke.mock.calls.find((call) => call[0] === "ssh_sftp_download")!;
    const operationId = (call[1] as { operationId: string }).operationId;
    await act(async () =>
      native.listener!({
        payload: {
          operationId: "foreign",
          phase: "download",
          transferredBytes: 999,
          totalBytes: 1000,
          state: "running",
        },
      }),
    );
    expect(context.host.textContent).not.toContain("999");
    await act(async () =>
      native.listener!({
        payload: {
          operationId,
          phase: "download",
          transferredBytes: 64,
          totalBytes: 128,
          state: "running",
        },
      }),
    );
    expect(context.host.textContent).toContain("64 B / 128 B");
    await act(async () => finish());
  } finally {
    await context.cleanup();
  }
});

it("lists recovery metadata without auto-resume and requires fresh upload replacement consent", async () => {
  const context = await setup([
    {
      id: "saved-recovery",
      direction: "upload",
      localPath: "C:/source.txt",
      remotePath: "/remote/target.txt",
      partialBytes: 10,
      totalBytes: 20,
    },
  ]);
  try {
    expect(native.invoke).not.toHaveBeenCalledWith("ssh_sftp_resume", expect.anything());
    await act(async () => context.button("Review resume").click());
    expect(context.host.textContent).toContain("/remote/target.txt");
    expect(context.button("Resume").getAttribute("aria-disabled")).toBe("true");
    await act(async () =>
      context.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    expect(context.button("Resume").disabled).toBe(false);
    native.invoke.mockResolvedValueOnce(undefined);
    await act(async () => context.button("Resume").click());
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_resume",
      expect.objectContaining({
        connectionId: "canonical-server",
        recoveryId: "saved-recovery",
        overwriteConfirmed: true,
      }),
    );
  } finally {
    await context.cleanup();
  }
});

it("requires fresh replacement consent for every upload, resets on rename, and refreshes the listing", async () => {
  const context = await setup();
  try {
    await context.list();
    // Even an absent name requires explicit consent because the directory can change remotely.
    native.open.mockResolvedValueOnce("C:/chosen.txt");
    await act(async () => context.button("Upload").click());
    const checkbox = context.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.checked).toBe(false);
    expect(context.button("Upload file").getAttribute("aria-disabled")).toBe("true");
    await act(async () => checkbox.click());
    expect(context.button("Upload file").disabled).toBe(false);
    // Renaming resets consent so the owner confirms the new target name.
    const nameInput = context.host.querySelector<HTMLInputElement>('input[value="chosen.txt"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        nameInput,
        "renamed.txt",
      );
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(checkbox.checked).toBe(false);
    expect(context.button("Upload file").getAttribute("aria-disabled")).toBe("true");
    await act(async () => checkbox.click());
    expect(context.button("Upload file").disabled).toBe(false);
    native.invoke.mockImplementation(async (command: string) => {
      if (command === "ssh_sftp_upload") return 123;
      if (command === "ssh_sftp_list")
        return [...initialEntries, { name: "renamed.txt", kind: "file", size: 123 }];
      return [];
    });
    await act(async () => context.button("Upload file").click());
    const uploadCall = native.invoke.mock.calls.find(([cmd]) => cmd === "ssh_sftp_upload")!;
    expect(uploadCall[1]).toMatchObject({
      connectionId: "canonical-server",
      localPath: "C:/chosen.txt",
      remotePath: "./renamed.txt",
      overwriteConfirmed: true,
    });
    const listCalls = native.invoke.mock.calls.filter(([cmd]) => cmd === "ssh_sftp_list");
    const refreshCall = listCalls.at(-1)!;
    expect(refreshCall[1]).toMatchObject({ connectionId: "canonical-server", path: "." });
    expect((refreshCall[1] as { operationId: string }).operationId).not.toBe(
      (uploadCall[1] as { operationId: string }).operationId,
    );
    expect(context.host.textContent).toContain("123 B");
    expect(context.host.textContent).toContain("renamed.txt");

    // Preserve the upload result when the post-upload listing refresh fails.
    native.open.mockResolvedValueOnce("C:/file.txt");
    await act(async () => context.button("Upload").click());
    const secondCheckbox = context.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(secondCheckbox.checked).toBe(false);
    expect(context.button("Upload file").getAttribute("aria-disabled")).toBe("true");
    await act(async () => secondCheckbox.click());
    native.invoke.mockImplementation(async (command: string) => {
      if (command === "ssh_sftp_upload") return 5;
      if (command === "ssh_sftp_list") throw new Error("refresh failed");
      return [];
    });
    await act(async () => context.button("Upload file").click());
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_upload",
      expect.objectContaining({ remotePath: "./file.txt", overwriteConfirmed: true }),
    );
    expect(context.host.textContent).toContain("5 B");
    expect(context.host.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not complete the file action.",
    );
    expect(context.host.querySelector('input[value="file.txt"]')).toBeNull();
  } finally {
    await context.cleanup();
  }
});

it("requires target inspection and metadata-only dismissal after uncertain publication", async () => {
  const context = await setup([
    {
      id: "uncertain",
      direction: "upload",
      localPath: "C:/source",
      remotePath: "/target",
      partialBytes: 0,
      publication: "unknown",
    },
  ]);
  try {
    expect(context.host.textContent).toContain("Publication outcome unknown");
    expect(context.button("Review resume").getAttribute("aria-disabled")).toBe("true");
    expect(native.invoke).not.toHaveBeenCalledWith("ssh_sftp_resume", expect.anything());
    await act(async () => context.button("Dismiss recovery").click());
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_discard",
      expect.objectContaining({ recoveryId: "uncertain", connectionId: "canonical-server" }),
    );
  } finally {
    await context.cleanup();
  }
});

it("retains the last directory on a network failure instead of erasing it", async () => {
  const context = await setup();
  try {
    await context.list();
    native.invoke.mockRejectedValueOnce(new Error("connection interrupted"));
    await act(async () =>
      context.host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(context.host.textContent).toContain("file.txt");
    expect(context.host.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not complete the file action.",
    );
    expect(context.host.textContent).not.toContain("connection interrupted");
  } finally {
    await context.cleanup();
  }
});

const proxyEndpoint = {
  host: "target.invalid",
  port: 22,
  httpProxy: { host: "proxy.invalid", port: 3128 },
};
it("cancels a pending proxy approval without starting the late directory request", async () => {
  let approve!: (ticket: string) => void;
  approval.request.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        approve = resolve;
      }),
  );
  const context = await setup([], proxyEndpoint);
  try {
    native.invoke.mockResolvedValueOnce(undefined);
    await act(async () => context.button("Cancel").click());
    await act(async () => approve("late-ticket"));
    expect(native.invoke).toHaveBeenCalledWith("ssh_sftp_cancel", expect.anything());
    expect(native.invoke).not.toHaveBeenCalledWith("ssh_sftp_list", expect.anything());
  } finally {
    await context.cleanup();
  }
});

it("cancels a pending download picker without starting the late transfer", async () => {
  const context = await setup([]);
  let choose!: (path: string) => void;
  native.save.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        choose = resolve;
      }),
  );
  try {
    await context.list();
    await act(async () =>
      context.host
        .querySelector<HTMLButtonElement>('button[aria-label="Download file.txt"]')!
        .click(),
    );
    native.invoke.mockResolvedValueOnce(undefined);
    await act(async () => context.button("Cancel").click());
    await act(async () => choose("C:/late-download.txt"));
    expect(native.invoke).not.toHaveBeenCalledWith("ssh_sftp_download", expect.anything());
  } finally {
    await context.cleanup();
  }
});

it("binds explicit SFTP list/download/upload to one approved operation and cancels without remote IO", async () => {
  approval.request.mockResolvedValueOnce(null).mockResolvedValue("one-operation-ticket");
  native.invoke.mockImplementation(async (command: string) =>
    command === "ssh_sftp_list"
      ? [{ name: "file.txt", kind: "file" }]
      : command === "ssh_sftp_upload"
        ? 12
        : [],
  );
  const context = await setup(undefined, proxyEndpoint);
  const submit = () =>
    act(async () =>
      context.host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
  try {
    // Opening the page asks for the list approval; a refusal makes no remote call.
    expect(approval.request).toHaveBeenCalledTimes(1);
    expect(native.invoke).not.toHaveBeenCalledWith("ssh_sftp_list", expect.anything());
    await submit();
    expect(approval.request).toHaveBeenLastCalledWith({
      connectionId: "canonical-server",
      endpoint: proxyEndpoint,
      operation: expect.objectContaining({
        kind: "sftpList",
        path: ".",
        operationId: expect.any(String),
      }),
    });
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_list",
      expect.objectContaining({ httpProxyTicketId: "one-operation-ticket", path: "." }),
    );
    native.save.mockResolvedValueOnce("C:/new.txt");
    await act(async () =>
      context.host.querySelector<HTMLButtonElement>('[aria-label="Download file.txt"]')!.click(),
    );
    const download = approval.request.mock.calls.find(
      ([request]) => request.operation.kind === "sftpDownload",
    )![0];
    expect(download.operation).toMatchObject({ remotePath: "./file.txt", localPath: "C:/new.txt" });
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_download",
      expect.objectContaining({
        operationId: download.operation.operationId,
        httpProxyTicketId: "one-operation-ticket",
      }),
    );
    native.open.mockResolvedValueOnce("C:/chosen.txt");
    await act(async () => context.button("Upload").click());
    expect(context.button("Upload file").getAttribute("aria-disabled")).toBe("true");
    await act(async () =>
      context.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    // Cancelling the follow-up list approval preserves the upload result.
    approval.request.mockResolvedValueOnce("one-operation-ticket").mockResolvedValueOnce(null);
    await act(async () => context.button("Upload file").click());
    const upload = approval.request.mock.calls.find(
      ([request]) => request.operation.kind === "sftpUpload",
    )![0];
    expect(upload.operation).toMatchObject({
      localPath: "C:/chosen.txt",
      remotePath: "./chosen.txt",
      overwriteConfirmed: true,
    });
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_upload",
      expect.objectContaining({
        operationId: upload.operation.operationId,
        overwriteConfirmed: true,
        httpProxyTicketId: "one-operation-ticket",
      }),
    );
    const listApprovals = approval.request.mock.calls.filter(
      ([request]) => request.operation.kind === "sftpList",
    );
    const refreshApproval = listApprovals.at(-1)![0];
    expect(refreshApproval.operation).toMatchObject({ kind: "sftpList", path: "." });
    expect(refreshApproval.operation.operationId).not.toBe(upload.operation.operationId);
    expect(context.host.textContent).toContain("12 B");
    expect(context.host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await context.cleanup();
  }
});
it("binds recovery resume/discard authorization to the exact recovery and overwrite decision", async () => {
  approval.request.mockResolvedValue("recovery-ticket");
  const context = await setup(
    [
      {
        id: "recovery-id",
        direction: "upload",
        localPath: "C:/source",
        remotePath: "/target",
        partialBytes: 2,
      },
    ],
    proxyEndpoint,
  );
  try {
    expect(approval.request).not.toHaveBeenCalledWith(
      expect.objectContaining({
        operation: expect.objectContaining({ kind: "sftpResume" }),
      }),
    );
    await act(async () => context.button("Review resume").click());
    await act(async () =>
      context.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await act(async () => context.button("Resume").click());
    expect(approval.request).toHaveBeenCalledWith({
      connectionId: "canonical-server",
      endpoint: proxyEndpoint,
      operation: expect.objectContaining({
        kind: "sftpResume",
        recoveryId: "recovery-id",
        overwriteConfirmed: true,
      }),
    });
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_resume",
      expect.objectContaining({
        httpProxyTicketId: "recovery-ticket",
        recoveryId: "recovery-id",
        overwriteConfirmed: true,
      }),
    );
  } finally {
    await context.cleanup();
  }
  native.invoke.mockReset();
  const second = await setup(
    [
      {
        id: "discard-id",
        direction: "download",
        localPath: "C:/source",
        remotePath: "/target",
        partialBytes: 2,
      },
    ],
    proxyEndpoint,
  );
  try {
    await act(async () => second.button("Discard partial").click());
    expect(approval.request).toHaveBeenCalledWith({
      connectionId: "canonical-server",
      endpoint: proxyEndpoint,
      operation: expect.objectContaining({ kind: "sftpDiscard", recoveryId: "discard-id" }),
    });
    expect(native.invoke).toHaveBeenCalledWith(
      "ssh_sftp_discard",
      expect.objectContaining({ httpProxyTicketId: "recovery-ticket", recoveryId: "discard-id" }),
    );
  } finally {
    await second.cleanup();
  }
});

it("clears upload replacement consent when navigating to another remote directory or back", async () => {
  const context = await setup();
  try {
    await context.list();
    native.open.mockResolvedValueOnce("C:/chosen.txt");
    await act(async () => context.button("Upload").click());
    const checkbox = () => context.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => checkbox().click());
    expect(checkbox().checked).toBe(true);
    expect(context.button("Upload file").disabled).toBe(false);

    // Navigating into another directory clears consent bound to the prior directory.
    native.invoke.mockImplementation(async (command: string) =>
      command === "ssh_sftp_list" ? [{ name: "other.txt", kind: "file" }] : [],
    );
    await act(async () => context.button("folder").click());
    expect(checkbox().checked).toBe(false);
    expect(context.button("Upload file").getAttribute("aria-disabled")).toBe("true");

    // Returning to the original directory must not resurrect cleared consent.
    native.invoke.mockImplementation(async (command: string) =>
      command === "ssh_sftp_list" ? initialEntries : [],
    );
    await act(async () =>
      context.host
        .querySelector<HTMLButtonElement>('button[aria-label="Parent directory"]')!
        .click(),
    );
    expect(checkbox().checked).toBe(false);
    expect(context.button("Upload file").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await context.cleanup();
  }
});

it("clears resume replacement consent when closing review or switching recoveries", async () => {
  const context = await setup([
    {
      id: "recovery-a",
      direction: "upload",
      localPath: "C:/a.txt",
      remotePath: "/dir-a/name.txt",
      partialBytes: 5,
    },
    {
      id: "recovery-b",
      direction: "upload",
      localPath: "C:/b.txt",
      remotePath: "/dir-b/name.txt",
      partialBytes: 5,
    },
  ]);
  try {
    const reviewButtons = () =>
      Array.from(context.host.querySelectorAll("button")).filter(
        (element) => element.textContent === "Review resume",
      );
    const checkbox = () => context.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => reviewButtons()[0]!.click());
    await act(async () => checkbox().click());
    expect(checkbox().checked).toBe(true);
    expect(context.button("Resume").disabled).toBe(false);

    // Switching to another recovery clears consent.
    await act(async () => reviewButtons()[1]!.click());
    expect(checkbox().checked).toBe(false);
    expect(context.button("Resume").getAttribute("aria-disabled")).toBe("true");

    // Closing review and reopening the same recovery requires fresh consent.
    await act(async () => checkbox().click());
    expect(checkbox().checked).toBe(true);
    await act(async () => context.button("Close").click());
    await act(async () => reviewButtons()[1]!.click());
    expect(checkbox().checked).toBe(false);
    expect(context.button("Resume").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await context.cleanup();
  }
});
