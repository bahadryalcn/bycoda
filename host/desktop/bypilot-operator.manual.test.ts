import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ConversationDesktopControlTools } from "../conversation/conversation-desktop-control-tools";
import { HostDesktopHelper } from "../desktop-helper";
import { HostStore } from "../store";
import type { OperatorResult } from "./bypilot-operator";
import { HostDesktopControl } from "./desktop-control-host";
import { sameDesktopApp } from "./desktop-control-permission";
import { readDesktopPresenceWithVoice } from "./desktop-voice-activity";
import { operatorWindow } from "./operator-target";
import { createOwnerInputMonitor } from "./owner-input";

// Manual Windows check. Use an empty desktop/profile with session restore off.
// With owner consent, set BYCODA_OPERATOR_LIVE=owner-approved for this test only.
// Requires an already prepared, verified helper. Double Escape stops the run.
const consent = () =>
  process.platform === "win32" && process.env.BYCODA_OPERATOR_LIVE === "owner-approved";
it.runIf(consent())(
  "reads back physical input in three newly opened windows",
  async () => {
    const helper = new HostDesktopHelper();
    const dir = await mkdtemp(join(tmpdir(), "bycoda-operator-"));
    const store = new HostStore(join(dir, "host.db"));
    const desktop = new HostDesktopControl(store, {
      ownerInput: createOwnerInputMonitor,
      presence: readDesktopPresenceWithVoice,
    });
    const owner = { kind: "owner", id: "manual" } as const;
    const tools = new ConversationDesktopControlTools({
      desktop,
      store,
      environmentId: "manual",
      presence: async () => ({
        ...(await readDesktopPresenceWithVoice()),
        ownerPresent: undefined,
      }),
    });
    const call = (action: string, input: object) =>
      tools.call(
        action,
        { ...input, requestId: randomUUID() },
        { kind: "assistant-thread", threadId: "manual", environmentId: "manual" },
        undefined,
        consent,
      );
    const operate = async (...steps: object[]) => {
      const response = await call("desktop.workflow", { action: "operate", steps });
      const report: OperatorResult = JSON.parse(response.dataJson!);
      if (
        report.state === "stopped" ||
        report.state === "unknown" ||
        (report.reason && !report.reason.startsWith("unverified_step_")) ||
        "unavailable" in report.observation
      )
        throw new Error(report.reason ?? "No usable observation");
      return report.observation;
    };
    try {
      const binary = await helper.prepared("agent-desktop");
      if (!binary) throw new Error("A verified desktop helper is required.");
      await desktop.request(
        {
          op: "configure",
          expectedVersion: 0,
          configuration: {
            enabled: true,
            permissionMode: "full",
            allowPhysicalInput: true,
            allowedApps: [],
            binaryPath: binary.binaryPath,
            binarySha256: binary.binarySha256,
          },
        },
        owner,
      );
      await desktop.request({ op: "apps.list" }, owner);
      const windows = async (app: string) =>
        ((await desktop.request({ op: "windows.list" }, owner)).windows ?? []).filter((w) =>
          sameDesktopApp(w.app, app, "win32"),
        );
      const press = (...keys: string[]) => ({ kind: "press", keys });
      const type = (text: string) => ({ kind: "type", text });
      for (const [app, input, expected] of [
        ["CalculatorApp", [press("escape", "1", "8", "plus", "9", "enter")], "27"],
        ["notepad", [type("Bycoda"), press("+")], "Bycoda+"],
        ["msedge", [press("ctrl+l"), type("about:blank#"), press("plus")], "about:blank#+"],
      ] as const) {
        if ((await windows(app)).length) throw new Error("Close " + app + " before this check.");
        const opened = await operate({ kind: "launch", app });
        const [first, other] = await windows(app);
        if (other || !first?.foreground || first.id !== opened.windowId)
          throw new Error("Ambiguous launch");
        const target = { app: first.app, windowId: first.id };
        const focusedText = async () => {
          const response = await call("desktop.workflow", {
            action: "operate",
            steps: [{ kind: "read", ...target, target: { focus: true } }],
          });
          const report: OperatorResult = JSON.parse(response.dataJson!);
          if (!report.verified) throw new Error("Cannot confirm the active text field");
          return report.steps?.[0].text;
        };
        if (app === "notepad" && (await focusedText()) !== "")
          throw new Error("This check requires a blank editor");
        const result = await operate(...input.map((step) => ({ ...step, ...target })), {
          kind: "read",
          ...target,
        });
        const lines = [result.accessibilityText, result.ocrText].join("\n");
        const matched = app === "CalculatorApp" ? /\b27\b/.test(lines) : lines.includes(expected);
        if (app === "notepad" && (await focusedText()) === expected)
          await operate({ ...press("ctrl+a", "backspace"), ...target });
        const [live, extra] = await windows(app);
        if (extra || !live?.foreground || live.id !== first.id || live.pid !== first.pid)
          throw new Error("Window changed before close");
        await operatorWindow.run(live, () =>
          call("desktop.window", { ...target, action: "close" }),
        );
        await expect.poll(async () => (await windows(app)).length, { timeout: 5000 }).toBe(0);
        expect(matched).toBe(true);
      }
    } finally {
      await desktop.close();
      await helper.close();
      await store.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  180000,
);
