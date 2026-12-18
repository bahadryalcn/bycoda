import { describe, expect, it, vi } from "vitest";
import type { StudioService } from "../studio/service";
import {
  callStudioConversationTool,
  CONVERSATION_STUDIO_TOOLS,
  describeStudioConversationTool,
  isStudioConversationTool,
  STUDIO_READ_ACTIONS,
} from "./conversation-studio-tools";
import {
  conversationAuthorizationScope,
  conversationToolCatalog,
  validateSessionConversationTool,
} from "./conversation-tools";
import { createManagedToolCatalog, describeManagedTools, searchHubTools } from "./tool-management";

function createStudioMock() {
  return {
    getCapabilities: vi.fn(async () => ({ tier: "google_ai_ultra", surfaces: [] })),
    getStatus: vi.fn(async () => ({ browserDownloadsEnabled: true, activeJobs: [] })),
    runGemini: vi.fn(async (_root, input) => ({
      status: "completed",
      job: { id: "j-gemini" },
      result: input,
    })),
    runFlowVideo: vi.fn(async (_root, input) => ({
      status: "completed",
      job: { id: "j-video" },
      result: input,
    })),
    runFlowImage: vi.fn(async (_root, input) => ({
      status: "completed",
      job: { id: "j-image" },
      result: input,
    })),
    runMusic: vi.fn(async (_root, input) => ({
      status: "completed",
      job: { id: "j-music" },
      result: input,
    })),
    runNotebook: vi.fn(async (_root, input) => ({
      status: "completed",
      job: { id: "j-nb" },
      result: input,
    })),
    runTts: vi.fn(async (_root, input) => ({
      status: "completed",
      job: { id: "j-tts" },
      result: input,
    })),
    runCompose: vi.fn(async (_root, input) => ({
      status: "completed",
      job: { id: "j-ff" },
      result: input,
    })),
    listJobs: vi.fn(async () => [{ id: "j-1", status: "completed" }]),
    getJob: vi.fn(async (id: string) =>
      id === "j-1" ? { id: "j-1", status: "running" } : undefined,
    ),
    cancelJob: vi.fn(async (id: string) =>
      id === "j-1" ? { id: "j-1", status: "cancelled" } : undefined,
    ),
  } as unknown as StudioService;
}

describe("conversation-studio-tools", () => {
  it("registers all 12 studio tools with descriptions, read/write scopes, and search discovery", () => {
    const actions = Object.keys(CONVERSATION_STUDIO_TOOLS);
    expect(actions).toEqual([
      "studio.capabilities",
      "studio.status",
      "studio.gemini.run",
      "studio.flow.video",
      "studio.flow.image",
      "studio.music.generate",
      "studio.notebook.audio",
      "studio.voice.tts",
      "studio.compose",
      "studio.jobs.list",
      "studio.jobs.status",
      "studio.jobs.cancel",
    ]);

    for (const action of actions) {
      expect(isStudioConversationTool(action)).toBe(true);
      expect(describeStudioConversationTool(action)?.length).toBeGreaterThan(20);
      const expectedScope = (STUDIO_READ_ACTIONS as readonly string[]).includes(action)
        ? "read"
        : "write";
      expect(conversationAuthorizationScope(action)).toBe(expectedScope);
    }
    expect(isStudioConversationTool("images.status")).toBe(false);

    const managed = createManagedToolCatalog("conversation", conversationToolCatalog(true));
    const studioTools = managed.filter((tool) => tool.family === "studio");
    expect(studioTools).toHaveLength(12);
    expect(studioTools.every((tool) => tool.supported)).toBe(true);

    const search = searchHubTools(managed, { query: "lyria music" });
    expect(search.tools.some((tool) => tool.action === "studio.music.generate")).toBe(true);

    const described = describeManagedTools(managed, {
      ids: ["conversation:studio.flow.video"],
      format: "typescript",
    });
    expect(described.content).toContain("studio.flow.video");
    expect(described.content).not.toContain("unsupported");
  });

  it("validates schemas via validateSessionConversationTool", () => {
    expect(() => validateSessionConversationTool("studio.capabilities", {})).not.toThrow();
    expect(() =>
      validateSessionConversationTool("studio.flow.video", {
        prompt: "Neon Tokyo rain",
        engine: "omni_flash_1_2",
        resolution: "720p",
        durationSec: 8,
        dialogue: [{ speaker: "Host", line: "Welcome!" }, "Let's go."],
        outputPath: "out/clip.mp4",
      }),
    ).not.toThrow();
    expect(() =>
      validateSessionConversationTool("studio.flow.video", {
        prompt: "Missing output path",
      }),
    ).toThrow(/outputPath/);
    expect(() =>
      validateSessionConversationTool("studio.compose", {
        operation: "format_social",
        inputPath: "raw.mp4",
        outputPath: "reel.mp4",
        preset: "reels_9_16",
      }),
    ).not.toThrow();
  });

  it("dispatches every studio.* tool to StudioService and enforces session authorization", async () => {
    const studio = createStudioMock();
    const opts = {
      studio,
      sessionId: "session-42",
      projectId: "project-7",
      authorized: async () => true,
    };

    await callStudioConversationTool("/ws", "studio.capabilities", {}, opts);
    expect(studio.getCapabilities).toHaveBeenCalledTimes(1);

    await callStudioConversationTool("/ws", "studio.status", {}, opts);
    expect(studio.getStatus).toHaveBeenCalledTimes(1);

    await callStudioConversationTool(
      "/ws",
      "studio.gemini.run",
      { mode: "deep_think", prompt: "Analyze architecture" },
      opts,
    );
    expect(studio.runGemini).toHaveBeenCalledWith(
      "/ws",
      { action: "run", mode: "deep_think", prompt: "Analyze architecture" },
      expect.objectContaining({ sessionId: "session-42", projectId: "project-7" }),
    );

    await callStudioConversationTool("/ws", "studio.gemini.run", { action: "usage" }, opts);
    expect(studio.runGemini).toHaveBeenLastCalledWith(
      "/ws",
      { action: "usage" },
      expect.objectContaining({ sessionId: "session-42" }),
    );

    await callStudioConversationTool(
      "/ws",
      "studio.flow.video",
      { prompt: "Rocket launch", outputPath: "out/rocket.mp4", aspectRatio: "9:16" },
      opts,
    );
    expect(studio.runFlowVideo).toHaveBeenCalledWith(
      "/ws",
      expect.objectContaining({
        prompt: "Rocket launch",
        outputPath: "out/rocket.mp4",
        aspectRatio: "9:16",
      }),
      expect.objectContaining({ sessionId: "session-42" }),
    );

    await callStudioConversationTool(
      "/ws",
      "studio.flow.image",
      { mode: "whisk_remix", subjectPath: "sub.png", outputPath: "out/remix.png" },
      opts,
    );
    expect(studio.runFlowImage).toHaveBeenCalledTimes(1);

    await callStudioConversationTool(
      "/ws",
      "studio.music.generate",
      {
        surface: "google.musicfx.dj",
        prompts: [{ text: "lofi", weight: 1.2 }],
        outputPath: "out/dj.wav",
      },
      opts,
    );
    expect(studio.runMusic).toHaveBeenCalledWith(
      "/ws",
      expect.objectContaining({ surface: "google.musicfx.dj", outputPath: "out/dj.wav" }),
      expect.any(Object),
    );

    await callStudioConversationTool(
      "/ws",
      "studio.notebook.audio",
      { sources: [{ type: "text", value: "Notes" }], immersive: true, outputPath: "out/pod.wav" },
      opts,
    );
    expect(studio.runNotebook).toHaveBeenCalledTimes(1);

    await callStudioConversationTool(
      "/ws",
      "studio.voice.tts",
      { script: "Hello!", outputPath: "out/voice.wav" },
      opts,
    );
    expect(studio.runTts).toHaveBeenCalledTimes(1);

    await callStudioConversationTool(
      "/ws",
      "studio.compose",
      { operation: "extract_frame", videoPath: "in.mp4", atSec: 1.5, outputPath: "frame.png" },
      opts,
    );
    expect(studio.runCompose).toHaveBeenCalledWith(
      "/ws",
      { operation: "extract_frame", videoPath: "in.mp4", atSec: 1.5, outputPath: "frame.png" },
      expect.any(Object),
    );

    const listRes = await callStudioConversationTool(
      "/ws",
      "studio.jobs.list",
      { status: "completed" },
      opts,
    );
    expect(listRes).toEqual({ jobs: [{ id: "j-1", status: "completed" }] });
    expect(studio.listJobs).toHaveBeenCalledWith({
      sessionId: "session-42",
      status: "completed",
      limit: 50,
    });

    const statusRes = await callStudioConversationTool(
      "/ws",
      "studio.jobs.status",
      { jobId: "j-1" },
      opts,
    );
    expect(statusRes).toEqual({ job: { id: "j-1", status: "running" } });

    await expect(
      callStudioConversationTool("/ws", "studio.jobs.status", { jobId: "missing" }, opts),
    ).rejects.toThrow(/not found/i);

    const cancelRes = await callStudioConversationTool(
      "/ws",
      "studio.jobs.cancel",
      { jobId: "j-1" },
      opts,
    );
    expect(cancelRes).toEqual({ cancelled: true, job: { id: "j-1", status: "cancelled" } });

    // Revoked session authority refuses execution.
    await expect(
      callStudioConversationTool(
        "/ws",
        "studio.status",
        {},
        { ...opts, authorized: async () => false },
      ),
    ).rejects.toThrow(/revoked/i);
  });
});
