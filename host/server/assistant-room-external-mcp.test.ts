import { describe, expect, it, vi } from "vitest";
import { captureRoomProject } from "../assistant/management/assistant-management-dispatch";
import type { RoomManagementCall } from "../assistant/management/assistant-management-turn";
import { AssistantRoomActions } from "../assistant/management/assistant-permissions";
import { conversationExternalMcp } from "../conversation/conversation-external-mcp-tools";
import { McpWriteRefused } from "../mcp/hub/approval-policy";
import { registerRoomManagement } from "./assistant-room-management";

type Level = "ask" | "watch" | "everything";
function fixture(access: "read" | "write", projectId?: string) {
  let level: Level = "ask";
  let visible = true;
  const profile = async () => ({ permissionLevel: level, criticalExclusions: [] });
  const approve = vi.fn(async () => ({ approved: false }));
  const conversationDesktop = { callAssistantThread: approve, call: approve };
  const classify = vi.fn(async () => access);
  const run = vi.fn(async () => ({ text: "[]", isError: false, truncated: false }));
  const mcpHub = { dataDir: "" };
  // The first caller creates the hub's tools, so the Room below reaches this server.
  conversationExternalMcp(
    mcpHub,
    () => ({ classify, call: run }) as never,
    conversationDesktop as never,
  );
  const journal = vi.fn(async (_call: unknown, _id: string, effect: () => Promise<unknown>) =>
    effect(),
  );
  const ports: {
    roomManagement?: (call: RoomManagementCall, admission: object) => Promise<unknown>;
  } = {};
  const deps = {
    mcpHub,
    conversationDesktop,
    assistantPorts: ports,
    connections: { signal: new AbortController().signal },
    engine: {
      store: {
        environmentId: "host",
        project: async () => ({ cwd: "/fixture" }),
        db: {
          withAuthorization: async (_check: unknown, effect: () => Promise<unknown>) => effect(),
        },
      },
    },
    assistant: {
      threadBinding: async (id: string) => ({ id, projectId }),
      profile,
      ownerMessageTexts: async () => [],
      roomActions: new AssistantRoomActions(profile, async () => false),
      actionJournal: { run: journal },
    },
    roomVisibleProject: async () => visible,
    withRoomProjectScope: async (
      call: RoomManagementCall,
      _check: unknown,
      effect: (valid: () => boolean, source: { projectCwd: string }) => Promise<unknown>,
    ) => {
      captureRoomProject(call.projectId!, "/fixture");
      return effect(() => true, { projectCwd: "/fixture" });
    },
  };
  registerRoomManagement(deps as never, {} as never);
  return {
    approve,
    classify,
    run,
    journal,
    set: (next: { level?: Level; visible?: boolean }) => {
      level = next.level ?? level;
      visible = next.visible ?? visible;
    },
    call: (admission: object = {}) =>
      ports.roomManagement!(
        {
          threadId: "room",
          ...(projectId ? { projectId } : {}),
          family: "conversation",
          action: "mcp.tools.call",
          input: { server: "notes", tool: "find", arguments: {}, requestId: "r1" },
          requestId: "r1",
        },
        {
          environmentId: "host",
          deviceHash: "device",
          authorized: async () => true,
          onlyIfReads: true,
          ...admission,
        },
      ),
  };
}

describe.each([undefined, "project"])("an external call that may only read, in %s", (projectId) => {
  it("runs a trusted read and records it", async () => {
    const f = fixture("read", projectId);
    await expect(f.call()).resolves.toMatchObject({ value: { data: { text: "[]" } } });
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.journal).toHaveBeenCalledOnce();
  });

  it("neither asks about nor runs a change, whatever the permission level", async () => {
    for (const level of ["ask", "everything"] as const) {
      const f = fixture("write", projectId);
      f.set({ level });
      for (const admission of [{}, { unattended: { ownerText: "Check my notes" } }])
        await expect(f.call(admission)).rejects.toBeInstanceOf(McpWriteRefused);
      expect(f.approve).not.toHaveBeenCalled();
      expect(f.run).not.toHaveBeenCalled();
      expect(f.journal).toHaveBeenCalledTimes(2);
      // Without the demand it still needs the owner.
      await expect(f.call({ onlyIfReads: undefined })).rejects.toThrow("Owner denied");
      expect(f.approve).toHaveBeenCalledOnce();
    }
  });

  it("lets no hint past the owner's permission level or a revoked device", async () => {
    const f = fixture("read", projectId);
    f.set({ level: "watch" });
    await expect(f.call()).rejects.toThrow("permission does not allow");
    f.set({ level: "ask" });
    await expect(f.call({ authorized: async () => false })).rejects.toThrow("authority");
    expect(f.classify).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  });
});

it("does not even ask the server about a project the conversation cannot see", async () => {
  const f = fixture("read", "project");
  f.set({ visible: false });
  await expect(f.call()).rejects.toThrow();
  expect(f.classify).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});
