// @vitest-environment happy-dom
import { parseDiagnosticLine } from "@bycoda/account-contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { applyRemoteConnection } from "../../connections/model/remoteHealth";
import { currentViewName } from "../../../app/workspace/control/useNavigationBreadcrumbs";
import { recordHostConnection, recordNavigation, rpcErrorCode, traceHostRpc } from "./breadcrumbs";
import { clearUiLog, installUiLogBuffer, uiLogSnapshot } from "./uiLogBuffer";

const lines = () =>
  uiLogSnapshot()
    .split("\n")
    .filter(Boolean)
    .map((line) => parseDiagnosticLine(line));

beforeEach(() => clearUiLog());

describe("breadcrumbs", () => {
  it("records navigation by view and section only", () => {
    recordNavigation("settings", "appearance");
    const [line] = lines();
    expect(line?.category).toBe("ui.nav");
    expect(uiLogSnapshot()).toContain("section=appearance");
  });

  it("maps the open surface to a view name", () => {
    const base = {
      settingsOpen: false,
      searchViewOpen: false,
      inboxViewOpen: false,
      notesViewOpen: false,
      serversViewOpen: false,
      automationsViewOpen: false,
      socialBoardShown: false,
      taskBoardShown: false,
    } as never;
    expect(currentViewName(base)).toBe("conversation");
    expect(currentViewName({ ...(base as object), inboxViewOpen: true } as never)).toBe("inbox");
    expect(currentViewName({ ...(base as object), settingsOpen: true } as never)).toBe("settings");
  });

  it("records Host connection changes coming from the connection model", () => {
    applyRemoteConnection("env-1", { type: "ok", at: 1 });
    applyRemoteConnection("env-1", { type: "ok", at: 2 });
    const hostLines = lines().filter((line) => line?.category === "ui.host");
    expect(hostLines).toHaveLength(1);
    expect(uiLogSnapshot()).toContain("status=connected");
    recordHostConnection("unreachable", "connected");
    expect(uiLogSnapshot()).toContain("from=connected");
  });

  it("records a failed Host call with method, code and duration but never params or messages", async () => {
    const failing = Object.assign(new Error("secret prompt text"), { code: "RPC_TIMEOUT" });
    await expect(traceHostRpc("sessions.list", Promise.reject(failing))).rejects.toBe(failing);
    await expect(traceHostRpc("ok.call", Promise.resolve(1))).resolves.toBe(1);
    const text = uiLogSnapshot();
    expect(text).toMatch(
      /\[ui\.rpc\] request failed method=sessions\.list code=RPC_TIMEOUT ms=\d+/,
    );
    expect(text).not.toContain("secret");
    expect(text).not.toContain("ok.call");
  });

  it("falls back to the error class name, then a generic code", () => {
    expect(rpcErrorCode(new TypeError("x"))).toBe("TypeError");
    expect(rpcErrorCode({ code: "has spaces and a very long text ".repeat(4) })).toBe("error");
    expect(rpcErrorCode("boom")).toBe("string");
    expect(rpcErrorCode("RPC_WS_DETACHED: Native consumer detached before dispatch")).toBe(
      "RPC_WS_DETACHED",
    );
    expect(rpcErrorCode("Host rejected request: Attachment file is missing on this machine.")).toBe(
      "ATTACHMENT_MISSING",
    );
    expect(rpcErrorCode("RPC_WS_PRIVATE_USER_TEXT: secret")).toBe("string");
    expect(rpcErrorCode("Host rejected request: [HOST_STOPPING] Host is stopping.")).toBe(
      "HOST_STOPPING",
    );
    expect(rpcErrorCode("Host rejected request: [PRIVATE] secret")).toBe("string");
  });

  it("names the fixed refusals of the Host on this computer", () => {
    expect(
      rpcErrorCode(
        "Machine is unreachable. This app is updating bycoda Host on this computer; it answers again in about a minute.",
      ),
    ).toBe("HOST_UPDATING");
    expect(
      rpcErrorCode(
        "Machine is unreachable. bycoda Host on this computer is not answering; it may still be starting or it is stopped.",
      ),
    ).toBe("LOCAL_HOST_REFUSED");
    expect(
      rpcErrorCode("Machine is unreachable. Check the host and SSH tunnel, then reconnect."),
    ).toBe("MACHINE_UNREACHABLE");
    expect(
      rpcErrorCode("SSH connection failed (exit 255): connect to host 100.110.53.9 port 22"),
    ).toBe("SSH_FAILED");
    expect(rpcErrorCode("SSH timed out. Open Settings -> Machines")).toBe("SSH_TIMEOUT");
    expect(
      rpcErrorCode("The host request did not complete [RPC_HOST_UNAVAILABLE] (sessions.list)."),
    ).toBe("RPC_HOST_UNAVAILABLE");
    expect(rpcErrorCode("Machine is unreachable. private suffix")).toBe("string");
    expect(rpcErrorCode("Host rejected request: Session not found on this machine")).toBe(
      "SESSION_NOT_FOUND",
    );
    expect(rpcErrorCode("Host rejected request: Session belongs to another project.")).toBe(
      "SESSION_PROJECT_MISMATCH",
    );
    expect(rpcErrorCode("Host rejected request: Unsupported host method")).toBe(
      "UNSUPPORTED_METHOD",
    );
    for (const prefix of ["", "RPC_WS_SSH: "]) {
      expect(
        rpcErrorCode(
          `${prefix}Machine is unreachable. Automatic reconnect is off; reconnect it yourself.`,
        ),
      ).toBe("SSH_TUNNEL_NOT_OPEN");
      expect(rpcErrorCode(`${prefix}Machine is unreachable. No active SSH tunnel.`)).toBe(
        "SSH_TUNNEL_NOT_OPEN",
      );
    }
    expect(
      rpcErrorCode("Machine is unreachable. Account route identity could not be verified."),
    ).toBe("ACCOUNT_ROUTE_UNVERIFIED");
    expect(
      rpcErrorCode(
        "Host rejected request [RPC_AUTHORIZATION] (environment.describe). This machine no longer accepts this computer's pairing; pair it again.",
      ),
    ).toBe("RPC_AUTHORIZATION");
    expect(
      rpcErrorCode(
        "Host rejected request [RPC_ROUTE_REJECTED] (sessions.queue.get). A proxy or origin header in front of the machine was refused; check the route to it.",
      ),
    ).toBe("RPC_ROUTE_REJECTED");
    expect(
      rpcErrorCode(
        "Host rejected request [RPC_AUTHORIZATION] [RPC_PROOF_REQUIRED] (environment.describe). Re-pair this computer",
      ),
    ).toBe("RPC_PROOF_REQUIRED");
    expect(
      rpcErrorCode(
        "Host rejected request [RPC_PROOF_INVALID] (environment.describe). This computer's device proof was not accepted.",
      ),
    ).toBe("RPC_PROOF_INVALID");
    expect(
      rpcErrorCode(
        "RPC_WS_SUBSCRIPTION: Subscription identity, ownership or capacity is unavailable",
      ),
    ).toBe("RPC_WS_SUBSCRIPTION");
    expect(rpcErrorCode("RPC_WS_RESULT: Host result does not match its canonical contract")).toBe(
      "RPC_WS_RESULT",
    );
    expect(rpcErrorCode("Host returned HTTP 502")).toBe("HTTP_502");
    expect(rpcErrorCode("Host rejected request: Too many paths")).toBe("TOO_MANY_PATHS");
    expect(rpcErrorCode("Too many paths")).toBe("TOO_MANY_PATHS");
    expect(rpcErrorCode("Host rejected request: [TOO_MANY_PATHS] limit 64")).toBe("TOO_MANY_PATHS");
    expect(rpcErrorCode("Too many concurrent remote reads")).toBe(
      "TOO_MANY_CONCURRENT_REMOTE_READS",
    );
    expect(rpcErrorCode("Shared remote read timed out")).toBe("SHARED_REMOTE_READ_TIMEOUT");
    expect(rpcErrorCode("Shared remote read ended")).toBe("SHARED_REMOTE_READ_ENDED");
    expect(
      rpcErrorCode(
        "Host rejected request: ENOENT: no such file or directory, open 'C:/Users/secret/img.png'",
      ),
    ).toBe("ENOENT");
    expect(
      rpcErrorCode("Host rejected request: ETIMEDOUT: git status failed in /private/repo"),
    ).toBe("ETIMEDOUT");
    expect(rpcErrorCode("Host rejected request: Command timed out: git status /private/repo")).toBe(
      "HOST_COMMAND_TIMEOUT",
    );
    expect(rpcErrorCode("Host rejected request: Command timed out before launch.")).toBe(
      "GIT_START_TIMEOUT",
    );
    expect(rpcErrorCode("Host rejected request: Session does not belong to this project")).toBe(
      "SESSION_PROJECT_MISMATCH",
    );
    expect(rpcErrorCode("Host rejected request: Session read owner changed; retry")).toBe(
      "SESSION_SOURCE_CHANGED",
    );
    expect(
      rpcErrorCode("Host rejected request: Session was deleted; start a new conversation."),
    ).toBe("SESSION_DELETED");
    expect(rpcErrorCode("Host rejected request: Invalid session title")).toBe(
      "SESSION_UPDATE_INVALID",
    );
    expect(rpcErrorCode("Host rejected request: Path is outside this machine’s projects")).toBe(
      "PATH_OUTSIDE_WORKSPACE",
    );
    expect(
      rpcErrorCode(
        "Host rejected request: [COMMAND_INVALID] Choose an absolute directory path on the host",
      ),
    ).toBe("COMMAND_INVALID");
    expect(
      rpcErrorCode("Host rejected request: Project folder not found on this machine: /secret/dir"),
    ).toBe("PROJECT_FOLDER_MISSING");
    expect(
      rpcErrorCode(
        "Host rejected request: Checkpoint snapshot failed for /secret [CHECKPOINT_FAILED]",
      ),
    ).toBe("CHECKPOINT_FAILED");
    expect(rpcErrorCode("Host rejected request: Host read could not be completed.")).toBe(
      "HOST_READ_FAILED",
    );
    expect(rpcErrorCode("Invalid host response")).toBe("INVALID_HOST_RESPONSE");
    expect(rpcErrorCode("Host did not answer sessions.sync within 30 s.")).toBe("HOST_TIMEOUT");
  });

  it("keeps a confirmed missing CLI visible to the caller without warning about discovery", async () => {
    const missing = "Host rejected request: [PROVIDER_BINARY_UNAVAILABLE] Private path";
    expect(
      rpcErrorCode(
        "Host rejected request: cursor is not installed on this host or is missing from its PATH. Install its native CLI or standard npm package.",
      ),
    ).toBe("PROVIDER_BINARY_UNAVAILABLE");
    await expect(
      traceHostRpc("harness.command:binary.resolve.codex", Promise.reject(missing)),
    ).rejects.toBe(missing);
    expect(uiLogSnapshot()).toMatch(
      /INFO\s+\[ui\.rpc\] provider unavailable method=harness\.command:binary\.resolve\.codex code=PROVIDER_BINARY_UNAVAILABLE/,
    );
    expect(uiLogSnapshot()).not.toContain("Private path");

    await expect(
      traceHostRpc("harness.command:update.run.codex", Promise.reject(missing)),
    ).rejects.toBe(missing);
    expect(uiLogSnapshot()).toMatch(
      /WARN\s+\[ui\.rpc\] request failed method=harness\.command:update\.run\.codex/,
    );
  });
});

describe("window hooks", () => {
  it("captures console, uncaught errors, rejections, focus and network", () => {
    installUiLogBuffer();
    console.error("bad thing", { a: 1 });
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "boom",
        filename: "http://x/assets/app.js",
        lineno: 4,
        colno: 2,
        error: new Error("boom"),
      }),
    );
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("blur"));
    const text = uiLogSnapshot();
    expect(text).toContain("[ui.console] bad thing");
    expect(text).toContain("[ui.error] boom");
    expect(text).toContain("src=app.js:4:2");
    expect(text).toMatch(/WARN\s+\[ui\.network\] offline/);
    expect(text).toContain("[ui.window] blur");
  });
});
