# Host devices

## Devices

Create one `DeviceHost(hostStateDir, { nodePath?, npmCliPath? })` per host. The default uses the current Node runtime and npm's JS CLI beside it; the Host package ships npm next to its Node runtime. Device tools install on first use (`start` installs the hub, the first control action installs agent-device); **Set up device tools** does the same by hand. Setup never launches shell command strings or visible windows.

Expose authenticated RPC: `devices.status`, `devices.setup({ agentAccess })`, `devices.start`, `devices.stop`, `devices.list`, `devices.boot({ deviceId })`, `devices.capture({ deviceId })`, `devices.stream({ deviceId, cursor? })`, `devices.action({ deviceId, action })`. Every operation requires paired-host authentication; supplied project IDs are validated. Explicit machine tools omit foreign project/session IDs. Setup/start/stop/control are privileged mutations. When exposing tools to providers, derive their context from the active agent run. `DevicePanel` expects injected callbacks matching `DevicePanelApi`.

Setup is an explicit UI action: installs `expo-device-hub@0.26.1` and optionally `agent-device@0.21.41` into private host tool caches, preserving dependency license files. Installs stage in separate directories and become usable only after successful completion plus a marker. Existing/partial directories are retained rather than destructively cleaned. Node 22.12+, Android SDK/AVDs or Mac Xcode/simulator runtimes must already exist. SDK detection does not prove a runtime is installed; device discovery returns the concrete SDK errors. Packaged hosts also search their shared runtime parent for npm's JS CLI.

The host supplies detected Android SDK binary paths to its child processes. On a Mac with `/Applications/Xcode.app`, it supplies `DEVELOPER_DIR` when no explicit override exists, so an active CommandLineTools selection does not prevent simulator access. This does not change the system-wide `xcode-select` setting. iOS support requires a successful `xcrun --find simctl` probe; merely having `xcrun` is insufficient.

Native Mac discovery includes available iOS simulators that have never been used, which the hub's recent-device list omits. On every platform with an Android SDK, discovery uses that SDK's `emulator -list-avds` and `adb devices`. The hub asks `avdmanager` instead, which needs Java, may belong to a different SDK than the emulator, and cannot be started from Node on Windows; its Android errors are therefore dropped when an SDK is present. Windows and Linux Hosts boot emulators themselves, without an emulator window, and wait for Android's completed-boot property. Emulators draw with `-gpu host`: without a window the emulator otherwise renders on the CPU, which drops pictures as soon as the computer is busy. If that emulator exits before it finished booting, the Host starts it once more without the flag. On a Mac the hub boots the emulator, so the flag travels in `EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS`; a `-gpu` choice already set there is kept. Stopping the device host leaves booted simulators, emulators, and physical devices running.

The hub runs only on loopback in an owned hidden subprocess. Clients receive Android or iOS simulator H.264 video or bounded screenshot frames over the authenticated Host connection. Screenshot capture concurrency is one and frame size is capped at 4 MiB. Live viewing pauses when the panel is hidden.

### Computers and Android versions

`host/devices/android-sdk.ts` chooses the SDK: a configured `ANDROID_HOME` or `ANDROID_SDK_ROOT` that still has `adb`, then the usual Android Studio, Visual Studio, Homebrew and Linux package folders and any `platform-tools` on `PATH`, preferring one that can also start emulators. A phone needs only `adb`; emulators need the rest of an SDK.

What a person has to fix is reported as `CODE: explanation`. Codes are text inside existing fields, never new schema values, so installed clients keep working. In `devices.list` errors, a problem of one listed device is `CODE: serial: explanation`; the device is listed as not booted.

`devices.list` does not wait for its slowest source. A source that is still being read is named in `errors` with the text from `src/shared/model/deviceDiscovery.ts`. This is not a failure: clients keep the list, show no error and read again until the text is gone.

| Code                                                         | Cause                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------ |
| `DEVICE_UNAUTHORIZED`                                        | Nobody has allowed USB debugging on the phone yet      |
| `DEVICE_USB_DENIED`                                          | Linux: no udev rule, or the user is not in `plugdev`   |
| `DEVICE_NOT_READY`                                           | The phone is offline, in recovery or still connecting  |
| `DEVICE_ANDROID_TOO_OLD`                                     | Android 4.4 or older; input works, the screen does not |
| `DEVICE_EMULATORS_UNAVAILABLE`                               | The emulator tool failed; phones are still listed      |
| `DEVICE_EMULATOR_NO_VIRTUALIZATION`                          | No hardware virtualization, or no access to `/dev/kvm` |
| `DEVICE_EMULATOR_IMAGE_MISSING`, `DEVICE_EMULATOR_DISK_FULL` | The emulator cannot start                              |

Before Android 7, `adb shell` always exits with 0 and has no `cmd`: file tests answer in words and apps start by their launcher category. The appearance action succeeds only when Android answers with the requested mode, because Android 10 keeps its mode without an error. Android 5.0 emulators may never produce video; still captures then stay in place.

On macOS/Linux, actions invoke the pinned agent CLI with explicit device selectors, isolated `AGENT_DEVICE_STATE_DIR` and a 10-second idle timeout. Each action verifies its control session and reopens it if the idle daemon discarded it; potentially sent input is never automatically retried. JSON stdout is kept separate from runner diagnostics, and an agent result must confirm success. Windows Android control uses the SDK's `adb.exe` directly after the same explicit control setup. It supports tap, swipe, Home, opening Settings or a package ID, bounded UI hierarchy snapshots, and printable ASCII text. Unsupported text is rejected before input; user text is quoted for the Android shell. Home and other keys on Android go through one direct `adb` command on every platform. Some phones refuse input from a computer until **USB debugging (Security settings)** or **Disable permission monitoring** is on in Developer options and the phone has been restarted; every control path then fails with `DEVICE_INPUT_NOT_ALLOWED`, and the panel names those settings. This avoids the pinned agent daemon's incompatible Windows process-identity/truncation paths. Windows hub discovery is restricted to Android.

Actions invalidate cached frames before the panel refreshes. Capture and host mutations are serialized. `stop` explicitly stops only owned control helpers and the viewing hub; call `dispose` during server shutdown. No simulator/SDK/shared daemon is killed. Android screen-clicks use native pixels; iOS manual presses use logical points from the accessibility snapshot to avoid wrong Retina coordinate scaling. On Hosts with `devices.actions.v2`, `press` and `swipe` also take an optional `frame { width, height }`: the coordinates are then pixels of a captured frame of that size, and the Host maps them to the simulator's points using its device type profile (`mainScreenWidth`, `mainScreenHeight`, `mainScreenScale`). The desktop panel uses it to tap and swipe iOS simulator screens directly; like other iOS input, it needs an app opened through bycoda first. Physical iPhones are refused with `DEVICE_SCREEN_SIZE_UNAVAILABLE`. SDK/plugin refusal is displayed, never interpreted as success.

### Watching Mac iOS work from Windows

The **Tool machine** selector also supports **This computer** and saved remote
hosts independently of the conversation's project. Local Windows devices use an
existing Android SDK and AVD; iOS simulators require a Mac with full Xcode. The
selected machine owns setup, device discovery, boot, screenshots and controls.
Machine-scoped device requests use paired-host authentication without borrowing
another machine's project/session IDs. If a project ID is supplied, the host
still validates it. A target change clears controls, input and live viewing.

For interactive iOS control, enter the app name or bundle ID and choose **Open
app** before tapping, typing, or taking an accessibility snapshot. The pinned
agent requires an explicit app target; opening without one can leave its XCTest
runner in a blank screen and cause input to time out. The host remembers a
successfully opened target for reconnecting its private idle daemon. **Home**
uses the explicit `com.apple.springboard` target and can initialize control
without opening an arbitrary app. Opening an app is always a user action.

Select the conversation's Mac project/environment, connect to its host, then open **Conversation tools → Devices**. Start the device host (its tools install automatically the first time), select an iOS simulator, and choose **Boot**. **Live view** receives simulator video or fallback screenshots from the Mac through the authenticated Host connection. The panel requests control automatically for Home, typing, accessibility snapshots, and manual logical-point input. The app under test must be built and installed in the simulator through its existing project workflow.

The Windows client does not run iOS locally and does not connect to the device hub's private loopback server. The Mac needs full Xcode, an installed iOS simulator runtime, and an available simulator; interactive actions also need the pinned agent tool's XCTest runner to start successfully. Remote host transport support and current installed host/app versions must be verified separately from source tests. The panel provides a live simulator view and basic input. Physical iOS devices are not enumerated by the current simulator discovery contract.

Licenses checked at upstream primary sources: [expo-device-hub LICENSE](https://github.com/expo/expo-device-hub/blob/main/LICENSE), [agent-device LICENSE](https://github.com/callstack/agent-device/blob/v0.21.41/LICENSE). Both use MIT. External installation preserves its package license notices; no external source is vendored here.

## Agent actions

Agents control a device with `devices.action` under a device lease and a fresh `requestId`. Besides taps, swipes, text, Home, app open, appearance and text size, the tool offers `key` (`back`, `appSwitcher`) and `rotate` (`portrait`, `landscape`), and, on Hosts advertising `devices.actions.v2`, these actions (an older Host rejects them as unknown types):

- `openUrl { url }`: a deep link or web URL, 1 to 2048 characters, with a scheme and no whitespace or control characters. `intent:`, `file:`, `content:`, `javascript:` and `data:` are refused (`DEVICE_URL_SCHEME_REFUSED`). Android uses a `VIEW`/`BROWSABLE` intent; the link chooses the foreground app, so the Host forgets its remembered app target and iOS needs an explicit `openApp` before the next inspection or tap.
- `alert { decision: "accept" | "dismiss" }`: answers the visible system alert or permission prompt. Windows Android control refuses it (`DEVICE_ACTION_UNSUPPORTED`); inspect the dialog and press its button.
- `permission { app, permission, grant }`: grants or revokes one runtime permission of an installed app by Android package ID or iOS bundle ID. `permission` is one of `camera`, `microphone`, `photos`, `contacts`, `notifications`, `calendar`, `location`, `media-library`. Emulators and simulators only; physical devices and iOS without a Mac simulator are refused. Android has no `photos` (use `media-library`).
- `longPress { x, y, durationMs? }`: 100 to 5000 ms, default 800.
- `scroll { direction, amount? }`: `up`, `down`, `left` or `right`, `amount` 0.1 to 1 of the screen.
- `fill { inspectionId, nodeId, text }`: taps an inspected field, then types at its caret without clearing it. It applies the same inspection scope, expiry and fingerprint checks as `pressNode`, and the same text rules as `type`.

## Device recording

Hosts advertising `devices.recording.v1` expose `devices.recording.start { deviceId, requestId, maxSeconds? }`, `devices.recording.stop { recordingId }` and `devices.recording.status { recordingId? }`. They record the screen of a booted iOS simulator (`simctl io recordVideo`, H.264, macOS) or Android device (`screenrecord` on the device, then pulled and removed from it) as an MP4 in this Host's recordings area. Recording is passive: it needs no control lease and never touches the device, but agent calls still need **Agents can use devices**. `maxSeconds` is 1 to 180 (default 60). The same `requestId` returns the same recording, there is one recording per device, and it also ends when the device goes away or the Host shuts down. Stop returns the local path, `durationMs` and `bytes`. Recording runs on this Host only: `machineId` is refused (`DEVICE_RECORDING_MACHINE`), and an SSH-source device is refused with `DEVICE_RECORDING_SOURCE_UNSUPPORTED`. Browser recordings stay WebM.

## SSH device sources

An SSH device source lets this computer's Host use the simulators and emulators of a Mac or Linux server that does not run bycoda Host. It is managed in **Settings > Tools > Devices > Device sources > Add source > SSH server without Bycoda Host**, which offers the saved SSH servers (at most eight sources; a server that runs bycoda Host is added as a Host machine instead). Rows show an **SSH devices** badge, `user@host`, iOS and Android availability, and **Test connection**, **Reconnect** and **Remove**.

How it works: the Host runs the same `DeviceHost` code on the server inside a small runner (`device-runner.mjs`, installed under `~/.bycoda/device-host/`) and talks to it over one `ssh` session carrying newline-delimited JSON. There are no port forwards, so the device hub stays on the server's loopback and nothing listens on this computer. The hub and agent tools install on first use on the server, at the same pinned versions. Device IDs from a source are `ssh:<16 hex>:<remote id>`; leases stay on this Host.

Requirements:

- The OpenSSH client on this computer (`ssh` on PATH, or `System32\OpenSSH\ssh.exe` on Windows).
- Node 22.12 or newer with npm on the server (found on PATH, Homebrew, nvm, volta, fnm or mise locations).
- A known host key: the Host connects with `StrictHostKeyChecking=yes`, `BatchMode=yes` and no terminal, so no prompt can appear. Connect once from Servers to verify the key, and load a passphrase-protected key in the ssh agent.
- On the server: Xcode with a simulator runtime for iOS, or the Android SDK with an emulator, as for any device host.

The saved server's address, identity and certificate files and jump hosts stay in the desktop app. The desktop sends the effective endpoint to the Host, which keeps it in memory only. Adding, removing or connecting a source is accepted from this computer's own desktop only, and these methods are in no agent, Room or voice catalog. After a Host restart a source reports `DEVICE_SSH_NEEDS_DESKTOP` until the desktop sends the endpoint again, which it does when it connects to the local Host or opens the Devices panel or its settings. Per-hop jump settings, HTTP proxy routes and PowerShell servers are not supported.

Agents see each source in `machines.list` as `{ id: "ssh:<hex>", name, kind: "sshDevices" }`; passing it as `machineId` makes this Host handle `devices.*` itself rather than relay it to the desktop. Rooms and voice use this Host only. The `exp://` address of a preview must be reachable from the server. The connection starts on first use, reconnects with a backoff (1, 2, 5, 10, 30 s, five attempts), never retries authentication or host-key failures and never replays an action in flight, and ends after 15 idle minutes, on Remove or when the Host stops.

Errors: `DEVICE_SSH_CLIENT_MISSING` (no OpenSSH client), `DEVICE_SSH_NEEDS_DESKTOP`, `DEVICE_SSH_HOST_KEY` (unknown or changed key), `DEVICE_SSH_AUTH` (key refused or needs a passphrase), `DEVICE_SSH_UNREACHABLE`, `DEVICE_SSH_NODE` (Node 22.12 or npm missing), `DEVICE_SSH_BOOTSTRAP` (runner install failed: space, permissions or digest), `DEVICE_SSH_DISCONNECTED` (the last action may not have run), `DEVICE_SSH_ROUTE_UNSUPPORTED`, `DEVICE_SSH_ENDPOINT_INVALID`, `DEVICE_SSH_SOURCE_LIMIT` and `DEVICE_SOURCE_UNKNOWN`. Simulator and SDK errors pass through from the server unchanged.

Not verified by source tests: a real Mac or Linux server, Node detection under real version managers, hub, XCTest runner and video latency over ssh, Windows `ssh.exe` with agent and passphrase keys, jump hosts, and a packaged build containing `device-runner.mjs`. Other users of the server can reach its tokenless loopback hub.

## Live stream

### Media socket

Hosts advertising `devices.media.binary.v1` serve `GET /ws-device-media?deviceId=…`
(optionally `projectId`) with the subprotocol `bycoda.device-media.v1`. One socket
carries the picture to one viewer and that viewer's touches back. The upgrade needs the
paired bearer, the `x-bycoda-environment` header, device proof and an allowed host
header; a browser origin is refused, and one Host serves at most eight viewers. Access is
checked again every second.

Host to client, binary, big endian:

| Bytes                                                                 | Meaning                                                                          |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `u8` 1                                                                | One picture                                                                      |
| `u8` flags                                                            | Bit 0: key picture. Bit 1: reset, drop the decoder and start here                |
| `u16` video width, video height, display width, display height; `u64` | Encoded size, device display size, then the picture time in microseconds         |
| the rest                                                              | One complete H.264 Annex-B access unit; key pictures carry SPS and PPS           |
| `u8` 2, then UTF-8 JSON                                               | `input { ready, reason? }`, `inputFailed { seq, code }`, `ended { code, retry }` |

Client to Host: the single byte `0` acknowledges one picture. JSON text is `lease { leaseId }`,
`touch { seq, phase, x, y }` with `down`, `move`, `up` or `cancel` and coordinates from 0 to 1,
or `keyframe`.

All viewers of a device share one session, which stays ready for five seconds after the last
one left. A new viewer first receives the pictures since the last key picture, so a still
screen appears at once. A viewer with twelve unacknowledged pictures gets no queue: the Host
drops to the next key picture and asks the encoder for one.

Touches run in order and only failures are answered. The lease from `devices.control.claim` is
asserted at `down`; after that its end, or a check once a second, cancels the held pointer, as
do a closed socket and revoked access. A touch is never sent twice, and one viewer owns the
pointer until its release.

- **Android** (Windows and macOS Hosts) uses one scrcpy session from the pinned tool package for
  picture and control: up to 60 pictures per second, 8 Mbit/s, long side 1280 px. A rotation
  restarts the encoder and arrives as a reset.
- **iOS simulators** (macOS Hosts) use the pinned hub's private video feed and input socket, so
  a drag moves the page while the finger is down. The helper has no cancel: a cancelled touch is
  lifted where it was last.
- Other targets and devices of an SSH source end with `DEVICE_STREAM_UNSUPPORTED`; show
  `devices.stream` or `devices.capture` for them.

### RPC stream for other clients

Hosts advertising `transport.ws.devices.video.v1` publish H.264 chunks as soon
as they are ready on the authenticated `deviceVideo` subscription. A subscription
starts at a key picture and its acknowledged window bounds queued frames. Closing
or resynchronizing the viewer discards its old stream state. The `boundary` field
indicates whether a chunk ends on a complete recorder write. Existing clients
and Hosts can still use `devices.stream`.

Android Hosts advertising `devices.touch.v1` take normalized `devices.touch`
events under the active device lease. Clients dispatch `down`, coalesce pending
`move` events, and finish with `up` or `cancel`. The Host uses a control-only
scrcpy session from the pinned tool package. It prepares that session in the
background when a client claims control of a device nobody watches over the media
socket, and cancels a held pointer on lost authority. Keyboard and coordinate actions continue through `devices.action`.

`devices.stream` is a long-poll read of a raw H.264 Annex-B stream. It reads the same shared session as the media socket. If that session cannot start on an Android device, the platform recorder takes over (`adb exec-out screenrecord`, long side at most 1280 px, 4 Mbit/s). It returns `{ cursor, reset, base64, width, height }`: pass `cursor` back to continue; `reset: true` means the bytes start at SPS, PPS and the latest IDR, so the decoder must be reset. `width`/`height` are the device display size for input mapping, not the video size. Pictures are available as soon as they are complete. Only a read of the platform recorder, whose output has no picture boundaries, waits until it has been quiet for about 8 ms (at most 40 ms after the first new byte). A read without news returns an empty chunk after one second; a response of exactly `DEVICE_STREAM_MAX_CHUNK_BYTES` raw bytes was cut by the cap. Other targets fail with `DEVICE_STREAM_UNSUPPORTED:`; callers then fall back to `devices.capture`. The stream stops five seconds after the last read and with `devices.stop`. It is viewing only and is not an agent tool.
