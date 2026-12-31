import { spawn } from "node:child_process";
import type { OwnerInputChild } from "./windows-watcher";

// Fixed static JXA script: never interpolated with runtime values.
// Preflights Accessibility / Input Monitoring without prompting so missing
// permissions degrade cleanly to `unavailable`. Never swallows, delays, or logs
// keys: only Esc times, real HID mouse deltas and anonymous activity are emitted.
// Distinguishes hardware HID input from synthetic CGEventPost input via event
// source PID (`kCGEventSourceUnixProcessID === 0`) and source state
// (`kCGEventSourceStateID === kCGEventSourceStateHIDSystemState`).
export const MACOS_OWNER_INPUT_JXA = String.raw`
ObjC.import("AppKit");
ObjC.import("ApplicationServices");
ObjC.import("CoreGraphics");
ObjC.import("Foundation");

var stdoutHandle = $.NSFileHandle.fileHandleWithStandardOutput;
var startedAt = Number($.NSProcessInfo.processInfo.systemUptime);

function monotonicMs() {
  return Math.max(0, Math.round((Number($.NSProcessInfo.processInfo.systemUptime) - startedAt) * 1000));
}

function emit(obj) {
  try {
    var line = $(JSON.stringify(obj) + "\n");
    var data = line.dataUsingEncoding($.NSUTF8StringEncoding);
    if (data) stdoutHandle.writeData(data);
  } catch (_e) {}
}

function hasListenPermission() {
  // Never prompt the user: only call silent preflight checks.
  var trusted = false;
  try {
    if (typeof $.AXIsProcessTrusted !== "function") {
      ObjC.bindFunction("AXIsProcessTrusted", ["bool", []]);
    }
    if ($.AXIsProcessTrusted()) trusted = true;
  } catch (_e) {}
  if (trusted) return true;
  try {
    if (typeof $.CGPreflightListenEventAccess !== "function") {
      ObjC.bindFunction("CGPreflightListenEventAccess", ["bool", []]);
    }
    if ($.CGPreflightListenEventAccess()) return true;
  } catch (_e) {}
  return false;
}

function bindPosix() {
  try { ObjC.bindFunction("poll", ["int", ["void *", "unsigned int", "int"]]); } catch (_e) {}
  try { ObjC.bindFunction("read", ["long", ["int", "void *", "unsigned long"]]); } catch (_e) {}
  try { ObjC.bindFunction("kill", ["int", ["int", "int"]]); } catch (_e) {}
  try { ObjC.bindFunction("getppid", ["int", []]); } catch (_e) {}
  try { ObjC.bindFunction("_exit", ["void", ["int"]]); } catch (_e) {}
}

function createStdinChecker(parentPid) {
  // struct pollfd { int fd (0); short events (POLLIN = 1); short revents (0); }
  var pollTemplate = $.NSMutableData.dataWithLength(0);
  var pollBytes = [0, 0, 0, 0, 1, 0, 0, 0];
  for (var i = 0; i < pollBytes.length; i++) {
    var b = Ref("unsigned char");
    b[0] = pollBytes[i];
    pollTemplate.appendBytesLength(b, 1);
  }
  var pfd = $.NSMutableData.dataWithData(pollTemplate);
  var readBuf = $.NSMutableData.dataWithLength(256);
  var readPtr = readBuf.mutableBytes;
  var acc = "";
  return function shouldStop() {
    if (parentPid > 0) {
      try {
        if (Number($.getppid()) !== parentPid) return true;
      } catch (_e) {}
      try {
        if (Number($.kill(parentPid, 0)) !== 0) return true;
      } catch (_e) {}
    }
    try {
      pfd.setData(pollTemplate);
      var ready = Number($.poll(pfd.mutableBytes, 1, 0));
      if (ready > 0) {
        var n = Number($.read(0, readPtr, 256));
        if (n <= 0) return true;
        var chunk = $.NSString.alloc.initWithBytesLengthEncoding(readPtr, n, $.NSUTF8StringEncoding);
        if (chunk) {
          acc += ObjC.unwrap(chunk);
          if (acc.indexOf("\"stop\"") >= 0) return true;
          if (acc.length > 1024) acc = acc.slice(-256);
        }
      }
    } catch (_e) {}
    return false;
  };
}

function run() {
  var rawPayload = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("BYPILOT_OWNER_INPUT_PAYLOAD"));
  var payload = rawPayload ? JSON.parse(rawPayload) : {};
  var parentPid = Number(payload.parentPid) || 0;

  if (!hasListenPermission()) {
    emit({ type: "unavailable", reason: "permission_denied" });
    return;
  }

  bindPosix();
  var shouldStop = createStdinChecker(parentPid);

  // Prevent Dock icon or visible window when AppKit is initialized.
  try {
    var app = $.NSApplication.sharedApplication;
    if (app && typeof app.setActivationPolicy === "function") {
      app.setActivationPolicy(2); // NSApplicationActivationPolicyProhibited
    }
  } catch (_e) {}

  var pendingDx = 0;
  var pendingDy = 0;
  var lastMouseEmitAt = -20;

  function flushMouse(force) {
    if (pendingDx === 0 && pendingDy === 0) return;
    var now = monotonicMs();
    if (!force && now - lastMouseEmitAt < 20) return;
    var dx = Math.round(pendingDx);
    var dy = Math.round(pendingDy);
    pendingDx = 0;
    pendingDy = 0;
    lastMouseEmitAt = now;
    if (dx !== 0 || dy !== 0) {
      emit({ type: "mouse", dx: dx, dy: dy, at: now });
    }
  }

  // Primary listen-only path: AppKit global monitor inspecting the underlying CGEvent
  // source PID (kCGEventSourceUnixProcessID = 41) and state (kCGEventSourceStateID = 45).
  var monitor = null;
  var mask = (1 << 1) | (1 << 3) | (1 << 5) | (1 << 6) | (1 << 7) | (1 << 10) |
    (1 << 12) | (1 << 22) | (1 << 25) | (1 << 27);
  try {
    monitor = $.NSEvent.addGlobalMonitorForEventsMatchingMaskHandler(mask, function (event) {
      try {
        var cgEvent = event.CGEvent;
        if (!cgEvent) return;
        // Hardware HID events come from HIDSystemState (1) with source Unix PID 0.
        // Synthetic events posted via CGEventPost carry a non-zero source PID or non-HID state.
        var sourcePid = Number($.CGEventGetIntegerValueField(cgEvent, 41));
        var sourceState = Number($.CGEventGetIntegerValueField(cgEvent, 45));
        if (sourcePid !== 0 || sourceState !== 1) return;

        var evType = Number(event.type);
        if (evType === 10) {
          var keyCode = Number($.CGEventGetIntegerValueField(cgEvent, 9));
          var isRepeat = Number($.CGEventGetIntegerValueField(cgEvent, 8)) !== 0; // kCGKeyboardEventAutorepeat
          if (keyCode === 53 && !isRepeat) {
            emit({ type: "esc", at: monotonicMs() });
          } else if (!isRepeat) emit({ type: "activity" });
          return;
        }
        if (evType === 1 || evType === 3 || evType === 12 || evType === 22 || evType === 25)
          emit({ type: "activity" });
        if (evType === 5 || evType === 6 || evType === 7 || evType === 27) {
          var dx = Number($.CGEventGetDoubleValueField(cgEvent, 4));
          var dy = Number($.CGEventGetDoubleValueField(cgEvent, 5));
          if (Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0)) {
            pendingDx += dx;
            pendingDy += dy;
            flushMouse(false);
          }
        }
      } catch (_e) {}
    });
  } catch (_e) {
    monitor = null;
  }

  if (monitor) {
    emit({ type: "ready" });
    var runLoop = $.NSRunLoop.currentRunLoop;
    while (!shouldStop()) {
      runLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.025));
      flushMouse(false);
    }
    // Leave without removeMonitor: it frees a handler block the script engine still owns and
    // crashes osascript. The system drops the monitor with the process.
    return $._exit(0);
  }

  // Fallback listen-only path when JXA cannot bridge the ObjC block parameter:
  // queries kCGEventSourceStateHIDSystemState (1) directly, which ignores synthetic
  // CGEventPost input and never swallows or records non-Esc keys.
  var prevEscDown = false;
  var hasCursor = false;
  var lastX = 0;
  var lastY = 0;
  var sampledAt = Number($.NSProcessInfo.processInfo.systemUptime);
  try {
    prevEscDown = Boolean($.CGEventSourceKeyState(1, 53));
    var initialEv = $.CGEventCreate(null);
    if (initialEv) {
      var pt0 = $.CGEventGetLocation(initialEv);
      lastX = Number(pt0.x);
      lastY = Number(pt0.y);
      hasCursor = true;
    }
  } catch (_e) {
    emit({ type: "unavailable", reason: "event_monitor_failed" });
    return;
  }

  emit({ type: "ready" });
  while (!shouldStop()) {
    try {
      var escDown = Boolean($.CGEventSourceKeyState(1, 53));
      if (escDown && !prevEscDown) {
        emit({ type: "esc", at: monotonicMs() });
      }
      prevEscDown = escDown;

      var ageMove = Number($.CGEventSourceSecondsSinceLastEventType(1, 5));
      var ageLeft = Number($.CGEventSourceSecondsSinceLastEventType(1, 6));
      var ageRight = Number($.CGEventSourceSecondsSinceLastEventType(1, 7));
      var ageOther = Number($.CGEventSourceSecondsSinceLastEventType(1, 27));
      var hidAge = Math.min(ageMove, ageLeft, ageRight, ageOther);
      var uptime = Number($.NSProcessInfo.processInfo.systemUptime);
      if ([1, 3, 10, 12, 22, 25].some(function (kind) {
        return Number($.CGEventSourceSecondsSinceLastEventType(1, kind)) <= uptime - sampledAt;
      })) emit({ type: "activity" });
      // Only a hardware event since the last sample can explain this movement.
      var hidEventFresh = Number.isFinite(hidAge) && hidAge <= uptime - sampledAt;
      sampledAt = uptime;

      var curEv = $.CGEventCreate(null);
      if (curEv) {
        var pt = $.CGEventGetLocation(curEv);
        var cx = Number(pt.x);
        var cy = Number(pt.y);
        if (!hasCursor) {
          lastX = cx;
          lastY = cy;
          hasCursor = true;
        } else {
          var dx = cx - lastX;
          var dy = cy - lastY;
          lastX = cx;
          lastY = cy;
          if (hidEventFresh && (dx !== 0 || dy !== 0)) {
            emit({ type: "mouse", dx: Math.round(dx), dy: Math.round(dy), at: monotonicMs() });
          }
        }
      }
    } catch (_e) {}
    delay(0.02);
  }
}
`; // osascript calls run() itself.

export function spawnMacosOwnerInputWatcher(parentPid: number): OwnerInputChild {
  const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", MACOS_OWNER_INPUT_JXA], {
    shell: false,
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      ...process.env,
      BYPILOT_OWNER_INPUT_PAYLOAD: JSON.stringify({ parentPid }),
    },
  });
  child.unref();
  return child as unknown as OwnerInputChild;
}
