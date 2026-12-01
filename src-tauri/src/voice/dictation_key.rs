//! Dictation keys a window cannot handle itself on Windows: Caps Lock, whose light would
//! change, and combinations with Win, which would open the Start menu. A workspace window
//! asks for the key while it can use it, renews it, and gets `bycoda-dictation-key` events
//! back. It decides whether the microphone may open. While dictation is on, a window also
//! asks for sleep notices, which need no keyboard hook. Elsewhere there is no listener.
use tauri::{AppHandle, WebviewWindow};

#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
#[path = "dictation_key/lease.rs"]
mod lease;
#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
#[path = "dictation_key/machine.rs"]
mod machine;
#[cfg(windows)]
#[path = "dictation_key/windows.rs"]
mod windows;

/// `id` is the caller's number for this request; every event repeats it. The trigger
/// `Sleep` asks only for sleep notices. `renew` keeps a key the caller already has and
/// returns false when it no longer has it; it never takes the key from another window.
#[tauri::command(async)]
pub fn dictation_key_watch(
    app: AppHandle,
    window: WebviewWindow,
    trigger: String,
    hold_ms: u64,
    id: u64,
    renew: bool,
) -> Result<bool, String> {
    if !crate::window::is_workspace_window(window.label()) {
        return Err("Only workspace windows can use the dictation key".into());
    }
    watch(app, window.label(), &trigger, hold_ms, id, renew)
}

#[tauri::command(async)]
pub fn dictation_key_unwatch(window: WebviewWindow, id: u64) {
    release(window.label(), Some(id));
}

/// A closed, reloaded or failed page can no longer use the key. Never waits.
pub(crate) fn window_gone(label: &str) {
    release(label, None);
}

/// App exit. Windows also removes the hook when the process ends.
pub(crate) fn shutdown() {
    #[cfg(windows)]
    windows::post(windows::Command::Clear);
}

#[cfg(windows)]
fn watch(
    app: AppHandle,
    label: &str,
    trigger: &str,
    hold_ms: u64,
    id: u64,
    renew: bool,
) -> Result<bool, String> {
    let request = lease::Request {
        label: label.to_owned(),
        id,
    };
    if renew {
        return windows::ask(windows::Command::Renew(request));
    }
    let command = if trigger == "Sleep" {
        windows::Command::Sleep(request)
    } else {
        windows::Command::Watch(windows::Watch {
            trigger: machine::Trigger::parse(trigger).ok_or("This key needs no listener")?,
            hold_ms: hold_ms.clamp(100, 5_000),
            request,
        })
    };
    let result = windows::start(|| forward(app)).and_then(|()| windows::ask(command));
    if result.is_err() {
        // The request may still be waiting on a busy hook thread. This follows it there.
        release(label, Some(id));
    }
    result
}

#[cfg(not(windows))]
fn watch(_: AppHandle, _: &str, _: &str, _: u64, _: u64, _: bool) -> Result<bool, String> {
    Err("This dictation key works only on Windows".into())
}

#[cfg(windows)]
fn release(label: &str, id: Option<u64>) {
    windows::post(windows::Command::Release {
        label: label.to_owned(),
        id,
    });
}

#[cfg(not(windows))]
fn release(_: &str, _: Option<u64>) {}

/// Sends events from another thread, so the keyboard hook never waits for the app or for
/// Windows services.
#[cfg(windows)]
fn forward(app: AppHandle) -> Result<windows::Notify, String> {
    use tauri::Emitter;

    let (sender, notices) = std::sync::mpsc::channel::<windows::Notice>();
    std::thread::Builder::new()
        .name("dictation-key-events".into())
        .spawn(move || {
            for notice in notices {
                let signal = match notice.event {
                    windows::Event::Signal(machine::Signal::Press) => "press",
                    windows::Event::Signal(machine::Signal::Hold) => {
                        // A hold must not open the microphone behind a lock screen or a
                        // secure prompt. The check can be slow, so the age comes after it.
                        if !windows::desktop_available()
                            || !windows::bycoda_in_front()
                            || lease::hold_is_late(notice.at.elapsed())
                        {
                            continue;
                        }
                        "hold"
                    }
                    windows::Event::Suspended => "suspended",
                };
                let at = notice
                    .wall
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_or(0, |time| time.as_millis() as u64);
                // Keep the event name and fields in sync with src/platform/tauri/dictationKey.ts.
                let _ = app.emit_to(
                    notice.to.label.as_str(),
                    "bycoda-dictation-key",
                    serde_json::json!({ "id": notice.to.id, "signal": signal, "at": at }),
                );
            }
        })
        .map_err(|error| format!("Could not start dictation key events: {error}"))?;
    Ok(sender)
}
