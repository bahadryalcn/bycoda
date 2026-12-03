import { expect, it, vi } from "vitest";
import { HostDesktopHelper } from "./desktop-helper";
import {
  readDesktopHelper,
  readDesktopHelperBundle,
  type PreparedDesktopHelper,
} from "../scripts/setup/agent-desktop.mjs";

vi.mock("../scripts/setup/agent-desktop.mjs", async (original) => ({
  ...(await original<typeof import("../scripts/setup/agent-desktop.mjs")>()),
  readDesktopHelper: vi.fn(),
  readDesktopHelperBundle: vi.fn(),
}));

const prepared = {
  binaryPath: "/private/helper.exe",
  binarySha256: "a".repeat(64),
  sourceRef: "pinned",
  protocol: "2.5",
  version: "1.0.2",
  manifestPath: "/private/manifest.json",
} as PreparedDesktopHelper;
const allowed = async () => true;
it("prefers the bundled macOS helper and falls back to the prepared helper", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  const bundled = { ...prepared, binaryPath: "/package/agent-desktop" };
  vi.mocked(readDesktopHelperBundle).mockResolvedValueOnce(bundled);
  vi.mocked(readDesktopHelper).mockResolvedValue(prepared);
  const helper = new HostDesktopHelper();
  try {
    expect((await helper.request({ op: "status" }, allowed)).helper?.binaryPath).toBe(
      bundled.binaryPath,
    );
    expect(readDesktopHelper).not.toHaveBeenCalled();
    expect((await helper.request({ op: "status" }, allowed)).helper?.binaryPath).toBe(
      prepared.binaryPath,
    );
  } finally {
    Object.defineProperty(process, "platform", platform);
    vi.mocked(readDesktopHelper).mockReset();
    vi.mocked(readDesktopHelperBundle).mockReset();
    await helper.close();
  }
});

it("never builds during discovery and refuses missing owner authority", async () => {
  const prepare = vi.fn(),
    read = vi.fn(async () => undefined),
    helper = new HostDesktopHelper({ read, prepare });
  expect(await helper.request({ op: "status" }, allowed)).toEqual({ phase: "missing" });
  expect(prepare).not.toHaveBeenCalled();
  await expect(helper.request({ op: "prepare" }, async () => false)).rejects.toThrow(
    "owner authority",
  );
  expect(prepare).not.toHaveBeenCalled();
  await helper.close();
});
it("runs one explicitly requested preparation and returns verified metadata without enabling control", async () => {
  let finish!: (helper: PreparedDesktopHelper) => void;
  const prepare = vi.fn(
    () =>
      new Promise<PreparedDesktopHelper>((resolve) => {
        finish = resolve;
      }),
  );
  let available: PreparedDesktopHelper | undefined;
  const helper = new HostDesktopHelper({ read: async () => available, prepare });
  expect((await helper.request({ op: "prepare" }, allowed)).phase).toBe("preparing");
  await helper.request({ op: "prepare" }, allowed);
  expect(prepare).toHaveBeenCalledOnce();
  available = prepared;
  finish(prepared);
  await vi.waitFor(async () =>
    expect((await helper.request({ op: "status" }, allowed)).helper?.binarySha256).toBe(
      prepared.binarySha256,
    ),
  );
  await helper.close();
});
it("reports interruption only after its owned preparation has settled", async () => {
  let stopped!: () => void;
  const helper = new HostDesktopHelper({
    read: async () => undefined,
    prepare: (options) =>
      new Promise((_resolve, reject) => {
        options.signal!.addEventListener(
          "abort",
          () => {
            stopped = () => reject(new Error("The owned build was interrupted."));
          },
          { once: true },
        );
      }),
  });
  await helper.request({ op: "prepare" }, allowed);
  let returned = false;
  const cancelled = helper.request({ op: "cancel" }, allowed).then((result) => {
    returned = true;
    return result;
  });
  await vi.waitFor(() => expect(stopped).toBeTypeOf("function"));
  expect(returned).toBe(false);
  stopped();
  expect((await cancelled).phase).toBe("interrupted");
  await helper.close();
});
it("rejects unknown parameters and retains a failed preparation for explicit retry", async () => {
  const helper = new HostDesktopHelper({
    read: async () => undefined,
    prepare: async () => {
      throw new Error("The pinned compiler is unavailable.");
    },
  });
  await expect(helper.request({ op: "prepare", enable: true }, allowed)).rejects.toThrow();
  await helper.request({ op: "prepare" }, allowed);
  await vi.waitFor(async () =>
    expect((await helper.request({ op: "status" }, allowed)).phase).toBe("failed"),
  );
  expect((await helper.request({ op: "status" }, allowed)).error).toContain("compiler");
  await helper.close();
});

it("keeps the cua-driver helper state separate from agent-desktop", async () => {
  const helper = new HostDesktopHelper({
    read: async () => undefined,
    cua: {
      read: async () => ({
        binaryPath: "C:/helpers/cua-driver.exe",
        binarySha256: "b".repeat(64),
        sourceRef: "cua-driver-rs-v0.49.11",
        protocol: "mcp",
        version: "0.49.11",
        manifestPath: "C:/helpers/manifest.json",
      }),
    },
  });
  expect((await helper.request({ op: "status" }, allowed)).phase).toBe("missing");
  const cua = await helper.request({ op: "status", driver: "cua-driver" }, allowed);
  expect(cua).toMatchObject({ phase: "ready", helper: { protocol: "mcp", version: "0.49.11" } });
  await helper.close();
});
