//! Dictation keys a window cannot handle itself on Windows: Caps Lock, whose light would
//! change, and combinations with Win, which would open the Start menu. A workspace window
//! asks for the key while it can use it and gets `bycoda-dictation-key` events back. It
//! decides whether the microphone may open. Elsewhere there is no listener.
use tauri::{AppHandle, WebviewWindow};

#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
#[path = "dictation_key/machine.rs"]
mod machine;
#[cfg(windows)]
#[path = "dictation_key/windows.rs"]
mod windows;

/// The window that asked last; only it can stop its own request.
#[cfg(windows)]
static OWNER: std::sync::Mutex<Option<(String, u64)>> = std::sync::Mutex::new(None);

/// `id` is the caller's number for this request; every event repeats it.
#[tauri::command(async)]
pub fn dictation_key_watch(
    app: AppHandle,
    window: WebviewWindow,
    trigger: String,
    hold_ms: u64,
    id: u64,
) -> Result<(), String> {
    if !crate::window::is_workspace_window(window.label()) {
        return Err("Only workspace windows can use the dictation key".into());
    }
    watch(app, window.label(), &trigger, hold_ms, id)
}

#[tauri::command(async)]
pub fn dictation_key_unwatch(window: WebviewWindow, id: u64) -> Result<(), String> {
    release(window.label(), Some(id))
}

/// A closed or reloaded window can no longer use the key.
pub(crate) fn window_gone(label: &str) {
    if let Err(error) = release(label, None) {
        log::warn!("Could not stop the dictation key: {error}");
    }
}

/// App exit.
pub(crate) fn shutdown() {
    #[cfg(windows)]
    {
        let Ok(mut owner) = OWNER.lock() else { return };
        *owner = None;
        let _ = windows::configure(None, unreachable_notify);
    }
}

#[cfg(windows)]
fn watch(
    app: AppHandle,
    label: &str,
    trigger: &str,
    hold_ms: u64,
    id: u64,
) -> Result<(), String> {
    let trigger = machine::Trigger::parse(trigger).ok_or("This key needs no listener")?;
    let watch = windows::Watch {
        trigger,
        hold_ms: hold_ms.clamp(100, 5_000),
        label: label.to_owned(),
        id,
    };
    let mut owner = OWNER.lock().map_err(|_| "Dictation key state is locked")?;
    windows::configure(Some(watch), || forward(app))?;
    *owner = Some((label.to_owned(), id));
    Ok(())
}

#[cfg(not(windows))]
fn watch(_: AppHandle, _: &str, _: &str, _: u64, _: u64) -> Result<(), String> {
    Err("This dictation key works only on Windows".into())
}

#[cfg(windows)]
fn release(label: &str, id: Option<u64>) -> Result<(), String> {
    let mut owner = OWNER.lock().map_err(|_| "Dictation key state is locked")?;
    let owned = owner
        .as_ref()
        .is_some_and(|(window, watch)| window == label && id.is_none_or(|id| id == *watch));
    if !owned {
        return Ok(());
    }
    *owner = None;
    windows::configure(None, unreachable_notify)
}

#[cfg(not(windows))]
fn release(_: &str, _: Option<u64>) -> Result<(), String> {
    Ok(())
}

/// `configure(None)` never starts the listener, so this sender is never used.
#[cfg(windows)]
fn unreachable_notify() -> std::sync::mpsc::Sender<(windows::Watch, windows::Notice)> {
    std::sync::mpsc::channel().0
}

/// Sends events from another thread, so the keyboard hook never waits for the app.
#[cfg(windows)]
fn forward(app: AppHandle) -> std::sync::mpsc::Sender<(windows::Watch, windows::Notice)> {
    use tauri::Emitter;

    let (sender, notices) = std::sync::mpsc::channel::<(windows::Watch, windows::Notice)>();
    let thread = std::thread::Builder::new()
        .name("dictation-key-events".into())
        .spawn(move || {
            for (watch, notice) in notices {
                let signal = match notice {
                    windows::Notice::Signal(machine::Signal::Press) => "press",
                    windows::Notice::Signal(machine::Signal::Hold) => "hold",
                    windows::Notice::Suspended => "suspended",
                };
                // Keep the event name in sync with src/platform/tauri/dictationKey.ts.
                let _ = app.emit_to(
                    watch.label.as_str(),
                    "bycoda-dictation-key",
                    serde_json::json!({ "id": watch.id, "signal": signal }),
                );
            }
        });
    if let Err(error) = thread {
        log::warn!("Could not start dictation key events: {error}");
    }
    sender
}
