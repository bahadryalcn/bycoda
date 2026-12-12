//! Native Windows dictation shortcuts and independent sleep notices. A workspace renews
//! its shortcut lease and receives `bycoda-dictation-key` events when it owns the listener.
//! The workspace decides whether to open the microphone and how to deliver the text.
use tauri::{AppHandle, WebviewWindow};

#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
#[path = "dictation_key/gesture.rs"]
mod gesture;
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

#[derive(Default, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct DictationKeyOptions {
    global: bool,
    push_to_talk: bool,
    tap: bool,
    active: bool,
}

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
    options: Option<DictationKeyOptions>,
) -> Result<bool, String> {
    if !crate::window::is_workspace_window(window.label()) {
        return Err("Only workspace windows can use the dictation key".into());
    }
    watch(
        app,
        window,
        &trigger,
        hold_ms,
        id,
        renew,
        options.unwrap_or_default(),
    )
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
    window: WebviewWindow,
    trigger: &str,
    hold_ms: u64,
    id: u64,
    renew: bool,
    options: DictationKeyOptions,
) -> Result<bool, String> {
    let label = window.label();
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
        let enhanced =
            (options.global || options.push_to_talk || options.tap) && trigger != "Record";
        let chord = if enhanced {
            Some(
                gesture::Chord::parse(trigger)
                    .ok_or("This shortcut is unsupported or reserved by Windows")?,
            )
        } else {
            None
        };
        windows::Command::Watch(windows::Watch {
            trigger: if enhanced {
                None
            } else {
                Some(machine::Trigger::parse(trigger).ok_or("This key needs no listener")?)
            },
            chord,
            mode: if enhanced && options.push_to_talk {
                gesture::Mode::PushToTalk
            } else if enhanced && options.tap {
                gesture::Mode::Tap
            } else {
                gesture::Mode::Hold
            },
            global: enhanced && options.global,
            active: trigger != "Record" && options.active,
            hwnd: window.hwnd().map_err(|error| error.to_string())?.0 as usize,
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
fn watch(
    _: AppHandle,
    _: WebviewWindow,
    _: &str,
    _: u64,
    _: u64,
    _: bool,
    _: DictationKeyOptions,
) -> Result<bool, String> {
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
    use machine::Signal;
    use std::{
        sync::mpsc::RecvTimeoutError,
        time::{Duration, Instant, SystemTime},
    };
    use windows::Event;

    let (sender, notices) = std::sync::mpsc::channel::<windows::Notice>();
    std::thread::Builder::new()
        .name("dictation-key-events".into())
        .spawn(move || {
            let mut speaking: Option<lease::Request> = None;
            let mut checked = Instant::now();
            let poll = Duration::from_millis(150);
            loop {
                if speaking.is_some() && checked.elapsed() >= poll {
                    checked = Instant::now();
                    if !windows::desktop_available() {
                        if let Some(request) = speaking.take() {
                            emit_signal(&app, &request, "cancel", SystemTime::now());
                            windows::post(windows::Command::Interrupt(request));
                        }
                    }
                }
                let notice = match if speaking.is_some() {
                    notices.recv_timeout(poll.saturating_sub(checked.elapsed()))
                } else {
                    notices.recv().map_err(|_| RecvTimeoutError::Disconnected)
                } {
                    Ok(notice) => notice,
                    Err(RecvTimeoutError::Timeout) => continue,
                    Err(RecvTimeoutError::Disconnected) => break,
                };
                let current = || {
                    !lease::hold_is_late(notice.at.elapsed())
                        && notice.power_epoch == windows::power_epoch()
                };
                let signal = match notice.event {
                    Event::Signal(Signal::Press) if !notice.enhanced => "press",
                    Event::Signal(Signal::Hold) => {
                        // A hold must not open the microphone behind a lock screen or a
                        // secure prompt. The check can be slow, so the age comes after it.
                        if !windows::desktop_available()
                            || (!notice.global && !windows::bycoda_in_front())
                            || !current()
                            || (notice.push_to_talk && speaking.as_ref() != Some(&notice.to))
                        {
                            continue;
                        }
                        "hold"
                    }
                    Event::Signal(Signal::Press) => {
                        if !windows::desktop_available() || !current() {
                            continue;
                        }
                        if notice.push_to_talk {
                            speaking = Some(notice.to.clone());
                            checked = Instant::now();
                        }
                        "press"
                    }
                    Event::Signal(Signal::Release) => {
                        if speaking.as_ref() != Some(&notice.to) {
                            continue;
                        }
                        speaking = None;
                        if !windows::desktop_available()
                            || (!notice.global && !windows::bycoda_in_front())
                            || !current()
                        {
                            "cancel"
                        } else {
                            "release"
                        }
                    }
                    Event::Signal(Signal::Cancel) => {
                        if speaking.as_ref() != Some(&notice.to) {
                            continue;
                        }
                        speaking = None;
                        "cancel"
                    }
                    Event::Suspended => "suspended",
                    Event::Unavailable => "unavailable",
                };
                emit_signal(&app, &notice.to, signal, notice.wall);
            }
        })
        .map_err(|error| format!("Could not start dictation key events: {error}"))?;
    Ok(sender)
}

#[cfg(windows)]
fn emit_signal(
    app: &AppHandle,
    request: &lease::Request,
    signal: &str,
    wall: std::time::SystemTime,
) {
    use tauri::Emitter;
    let at = wall
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64);
    // Keep the event name and fields in sync with src/platform/tauri/dictationKey.ts.
    let _ = app.emit_to(
        request.label.as_str(),
        "bycoda-dictation-key",
        serde_json::json!({ "id": request.id, "signal": signal, "at": at }),
    );
}
