import { beforeEach, describe, expect, it, vi } from "vitest";
import { processConstructions } from "../processConstruction.testSupport";
import {
  harnessSupportsAttachments,
  setHarnessAttachmentsSupported,
} from "../../../../features/sessions/model/session";
import type { SendTurnInput } from "../../core/types";

const mock = vi.hoisted(() => ({
  transport: undefined as "acp" | "stream-json" | undefined,
  acp: vi.fn(async () => undefined),
  stream: vi.fn(async () => undefined),
  text: vi.fn(async () => '{"title":"Remove activity background","workItem":null}'),
}));

vi.mock("../../core/child", () =>
  processConstructions.mock({
    killChild: vi.fn(async () => undefined),
    resolveAntigravityBinary: async () => ({
      path: "/bin/agy",
      args: [],
      transport: mock.transport,
    }),
  }),
);
vi.mock("./antigravity", () => ({
  sendAntigravityTurn: mock.acp,
  steerAntigravityTurn: vi.fn(),
  antigravitySteerReady: vi.fn(() => false),
  cancelAntigravityTurn: vi.fn(async () => undefined),
  respondAntigravityApproval: vi.fn(),
  respondAntigravityQuestion: vi.fn(),
  stopAntigravitySession: vi.fn(async () => undefined),
  forgetAntigravitySession: vi.fn(async () => undefined),
  bindAntigravitySession: vi.fn(),
}));
vi.mock("./antigravityStream", () => ({
  sendAntigravityStreamTurn: mock.stream,
  cancelAntigravityStreamTurn: vi.fn(async () => undefined),
  stopAntigravityStreamSession: vi.fn(async () => undefined),
  forgetAntigravityStreamSession: vi.fn(async () => undefined),
  bindAntigravityStreamSession: vi.fn(),
}));
vi.mock("./antigravityCatalog", () => ({ refreshAntigravityCatalog: vi.fn() }));
vi.mock("./antigravityText", () => ({ runAntigravityTextPrompt: mock.text }));

const { antigravityAdapter } = await import("./antigravityAdapter");
const { setAntigravitySteerSupported } = await import("./antigravitySteer");

const input = { sessionId: "s" } as SendTurnInput;

describe("antigravity adapter transport choice", () => {
  beforeEach(() => {
    mock.acp.mockClear();
    mock.stream.mockClear();
    mock.text.mockClear();
  });

  it("uses ACP when the host reports it, or says nothing", async () => {
    for (const transport of ["acp", undefined] as const) {
      mock.transport = transport;
      await antigravityAdapter.sendTurn(input);
    }
    expect(mock.acp).toHaveBeenCalledTimes(2);
    expect(mock.stream).not.toHaveBeenCalled();
  });

  it("uses stream-json when only the agy CLI was found", async () => {
    mock.transport = "stream-json";
    await antigravityAdapter.sendTurn(input);
    expect(mock.stream).toHaveBeenCalledWith(input, {
      path: "/bin/agy",
      args: [],
      transport: "stream-json",
    });
    expect(mock.acp).not.toHaveBeenCalled();
  });

  it("offers steering only once the probe finds the ACP transport", () => {
    expect(antigravityAdapter.canSteer).toBe(false);
    setAntigravitySteerSupported(true);
    expect(antigravityAdapter.canSteer).toBe(true);
    setAntigravitySteerSupported(false);
    expect(antigravityAdapter.canSteer).toBe(false);
  });

  it.each(["acp", "stream-json"] as const)(
    "refuses chat-only on %s before launching",
    async (transport) => {
      mock.transport = transport;
      await expect(
        antigravityAdapter.sendTurn({ ...input, modelSettings: { leanContext: "on" } }),
      ).rejects.toThrow("Antigravity chat-only mode is unavailable");
      expect(mock.acp).not.toHaveBeenCalled();
      expect(mock.stream).not.toHaveBeenCalled();
    },
  );
  it("generates session titles through runAntigravityTextPrompt", async () => {
    const generated = await antigravityAdapter.generateTitle?.({
      sessionId: "s",
      cwd: "/repo",
      message: "Remove the working indicator background",
    });
    expect(mock.text).toHaveBeenCalledOnce();
    expect(generated).toEqual({ title: "Remove activity background", workItem: null });
  });
});

describe("antigravity attachment support", () => {
  it("is on until the stream-json transport turns it off", () => {
    expect(harnessSupportsAttachments("antigravity")).toBe(true);
    setHarnessAttachmentsSupported("antigravity", false);
    expect(harnessSupportsAttachments("antigravity")).toBe(false);
    expect(harnessSupportsAttachments("claude")).toBe(true);
    setHarnessAttachmentsSupported("antigravity", true);
    expect(harnessSupportsAttachments("antigravity")).toBe(true);
    // fx never accepts them, whatever is toggled for other harnesses.
    expect(harnessSupportsAttachments("fx")).toBe(false);
  });
});
