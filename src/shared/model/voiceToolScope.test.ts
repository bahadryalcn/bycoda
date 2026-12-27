import { expect, it } from "vitest";
import {
  voiceGlobalToolAllowed,
  voiceRoomRelayAction,
  voiceSocialAccountless,
  voiceThreadToolAllowed,
} from "./voiceToolScope";
it("lets a Global conversation reach the owner tools without an account, and no other change", () => {
  for (const action of ["accounts.directory", "owner.operations", "owner.read", "owner.run"]) {
    expect(voiceSocialAccountless(action)).toBe(true);
    expect(voiceGlobalToolAllowed("social", action)).toBe(true);
  }
  expect(voiceSocialAccountless("replies.draft")).toBe(false);
  expect(voiceGlobalToolAllowed("social", "accounts.grants")).toBe(false);
});

it("relays every Global remote and social-send tool to the Room dispatcher", () => {
  for (const action of [
    "remote.grants.list",
    "remote.call",
    "remote.result",
    "social.send.propose",
    "social.send.status",
  ]) {
    expect(voiceGlobalToolAllowed("conversation", action)).toBe(true);
    expect(voiceRoomRelayAction(action)).toBe(true);
  }
  expect(voiceRoomRelayAction("tasks.list")).toBe(false);
});
it("allows approved cross-session control only with an explicit project scope", () => {
  for (const action of ["sessions.message", "sessions.cancel"]) {
    expect(voiceThreadToolAllowed("conversation", action)).toBe(true);
    expect(voiceGlobalToolAllowed("conversation", action)).toBe(false);
  }
});
it("permits only the finite desktop approval path for a real assistant thread and retains working-copy scope", () => {
  for (const action of [
    "desktop.launch",
    "desktop.clipboard",
    "desktop.act",
    "desktop.click",
    "desktop.setValue",
    "desktop.press",
    "desktop.status",
    "desktop.snapshot",
  ])
    expect(voiceThreadToolAllowed("conversation", action)).toBe(true);
  for (const action of [
    "desktop.configure",
    "desktop.resume",
    "desktop.stop",
    "shell.run",
    "desktop.arbitrary",
    "workspaces.delivery.merge",
    "workspaces.delivery.publish",
    "workspaces.cleanup.apply",
    "sprints.ingest",
  ])
    expect(voiceThreadToolAllowed("conversation", action)).toBe(false);
  for (const action of ["files.write", "browser.open"])
    expect(voiceThreadToolAllowed("conversation", action), action).toBe(true);
  // Terminals, browser and dev servers still need a visible project; folder files do not.
  for (const action of ["browser.open", "terminals.write", "devServers.start"])
    expect(voiceGlobalToolAllowed("conversation", action), action).toBe(false);
  expect(voiceThreadToolAllowed("shell", "desktop.launch")).toBe(false);
});

it("allows browser.read in voice wherever browser.frame is allowed", () => {
  for (const scope of [voiceThreadToolAllowed, voiceGlobalToolAllowed])
    expect(scope("conversation", "browser.read")).toBe(scope("conversation", "browser.frame"));
  expect(voiceThreadToolAllowed("conversation", "browser.read")).toBe(true);
});

it("lets the global thread reach owner-chosen folders and run commands, nothing broader", () => {
  for (const action of [
    "files.roots",
    "files.list",
    "files.read",
    "files.search",
    "files.write",
    "files.create",
    "files.rename",
    "files.move",
    "files.copy",
    "files.delete",
    "files.operation.status",
    "commands.run",
    "commands.run.status",
    "commands.run.cancel",
  ])
    expect(voiceGlobalToolAllowed("conversation", action), action).toBe(true);
  for (const action of ["commands.run", "commands.run.status", "commands.run.cancel"])
    expect(voiceThreadToolAllowed("conversation", action), action).toBe(true);
  for (const action of ["files.roots", "folders.set", "folders.get", "shell.run", "commands.exec"])
    expect(voiceThreadToolAllowed("conversation", action), action).toBe(false);
  // Choosing folders and the run-without-asking switch are owner settings, never tools.
  for (const action of ["folders.set", "folders.get", "assistant.folders.set"])
    expect(voiceGlobalToolAllowed("conversation", action), action).toBe(false);
});

it("lets both voice thread scopes use the owner's MCP connections", () => {
  for (const action of [
    "mcp.servers.list",
    "mcp.servers.describe",
    "mcp.tools.call",
    "mcp.list",
    "mcp.apply",
    "mcp.setEnabled",
    "mcp.signIn",
  ])
    for (const scope of [voiceGlobalToolAllowed, voiceThreadToolAllowed])
      expect(scope("conversation", action), action).toBe(true);
  for (const scope of [voiceGlobalToolAllowed, voiceThreadToolAllowed])
    expect(scope("conversation", "mcp.arbitrary")).toBe(false);
});

it("reaches the finite native Inbox in both Room scopes", () => {
  for (const action of ["inbox.list", "inbox.comment", "inbox.jira.move"]) {
    expect(voiceThreadToolAllowed("conversation", action), action).toBe(true);
    expect(voiceGlobalToolAllowed("conversation", action), action).toBe(true);
  }
  expect(voiceGlobalToolAllowed("conversation", "inbox.arbitrary")).toBe(false);
});

it("opens review notes and steward reads and runs to a project thread only", () => {
  for (const action of [
    "tasks.notes.read",
    "tasks.notes.resolve",
    "stewards.list",
    "stewards.get",
    "stewards.runNow",
  ]) {
    expect(voiceThreadToolAllowed("conversation", action), action).toBe(true);
    expect(voiceGlobalToolAllowed("conversation", action), action).toBe(false);
  }
  for (const action of ["stewards.update", "stewards.delete"])
    expect(voiceThreadToolAllowed("conversation", action), action).toBe(false);
});

it("allows this Host's device operations only with a project voice target", () => {
  for (const action of [
    "devices.status",
    "devices.preflight",
    "devices.preview",
    "devices.preview.status",
    "devices.start",
    "devices.boot",
    "devices.capture",
    "devices.action",
    "devices.control.status",
    "devices.control.claim",
    "devices.control.release",
    "devices.control.renew",
    "devices.inspect",
  ]) {
    expect(voiceThreadToolAllowed("conversation", action), action).toBe(true);
    expect(voiceGlobalToolAllowed("conversation", action), action).toBe(false);
  }
  expect(voiceGlobalToolAllowed("conversation", "devices.list")).toBe(true);
  expect(voiceThreadToolAllowed("conversation", "devices.setup")).toBe(false);
});

it("lets both thread scopes read Host limits and shell profiles", () => {
  for (const scope of [voiceGlobalToolAllowed, voiceThreadToolAllowed])
    for (const action of ["host.limits.status", "shell.profiles"])
      expect(scope("conversation", action), action).toBe(true);
});

it("lets the global thread use computer use, still without owner configuration", () => {
  for (const action of [
    "desktop.status",
    "desktop.snapshot",
    "desktop.windows.list",
    "desktop.find",
    "desktop.screenshot",
    "desktop.wait",
    "desktop.launch",
    "desktop.clipboard",
    "desktop.act",
    "desktop.click",
    "desktop.setValue",
    "desktop.press",
  ])
    expect(voiceGlobalToolAllowed("conversation", action), action).toBe(true);
  for (const action of ["desktop.configure", "desktop.stop", "desktop.resume", "desktop.arbitrary"])
    expect(voiceGlobalToolAllowed("conversation", action), action).toBe(false);
});
