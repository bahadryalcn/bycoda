//! Read-only presence for the voice lifecycle. This never opens a microphone or
//! changes session state. Query the caller's Windows session, not the console
//! session, so a disconnected remote desktop cannot appear present.

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPresence {
    idle_ms: u64,
    locked: bool,
    supported: bool,
}

#[tauri::command]
pub fn get_user_presence() -> Result<UserPresence, String> {
    platform_presence()
}

/// Locked or disconnected. An unknown state counts as locked.
#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn session_locked() -> bool {
    platform_presence().map_or(true, |presence| presence.locked)
}

/// macOS reports only the lock, so `supported` stays false: the idle time is unknown, and an
/// unlocked Mac does not prove that anyone is there.
#[cfg(target_os = "macos")]
fn platform_presence() -> Result<UserPresence, String> {
    Ok(UserPresence {
        idle_ms: 0,
        locked: mac_session::locked(),
        supported: false,
    })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_presence() -> Result<UserPresence, String> {
    Ok(UserPresence {
        idle_ms: 0,
        locked: false,
        supported: false,
    })
}

#[cfg(windows)]
fn platform_presence() -> Result<UserPresence, String> {
    use std::{mem::size_of, ptr};
    use windows_sys::Win32::{
        System::{
            RemoteDesktop::{
                ProcessIdToSessionId, WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx,
                WTSINFOEXW, WTS_CURRENT_SERVER_HANDLE,
            },
            SystemInformation::GetTickCount,
            Threading::GetCurrentProcessId,
        },
        UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
    };

    let native_error = |operation| format!("{operation}: {}", std::io::Error::last_os_error());
    let mut input = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: input is a correctly sized writable Win32 structure.
    if unsafe { GetLastInputInfo(&mut input) } == 0 {
        return Err(native_error("GetLastInputInfo"));
    }
    // Both clocks are milliseconds since boot in the same wrapping u32 domain.
    let idle_ms = elapsed_input_ms(unsafe { GetTickCount() }, input.dwTime);
    let mut session_id = 0;
    // SAFETY: querying our own process with a valid output pointer.
    if unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session_id) } == 0 {
        return Err(native_error("ProcessIdToSessionId"));
    }
    let mut buffer = ptr::null_mut();
    let mut bytes = 0;
    // A snapshot includes initial lock state and avoids a window event hook and
    // its registration lifetime. Polling callers observe unlock on the next read.
    // SAFETY: all output pointers are valid; the OS allocates buffer on success.
    if unsafe {
        WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            session_id,
            WTSSessionInfoEx,
            &mut buffer,
            &mut bytes,
        )
    } == 0
    {
        return Err(native_error("WTSQuerySessionInformationW"));
    }
    let info = if !buffer.is_null() && bytes as usize >= size_of::<WTSINFOEXW>() {
        // SAFETY: size checked above; unaligned read avoids assuming alignment
        // of the API's generic string-typed allocation.
        Some(unsafe { ptr::read_unaligned(buffer.cast::<WTSINFOEXW>()) })
    } else {
        None
    };
    // SAFETY: release the allocation with its owning API on every success path.
    unsafe { WTSFreeMemory(buffer.cast()) };
    let info = info.ok_or("Windows returned incomplete session presence")?;
    if info.Level != 1 {
        return Err("Windows returned an unsupported session presence level".to_owned());
    }
    // SAFETY: Level 1 identifies this union member.
    let session = unsafe { info.Data.WTSInfoExLevel1 };
    let locked = session_unavailable(session.SessionState, session.SessionFlags)
        .ok_or("Windows session lock state is unknown")?;
    Ok(UserPresence {
        idle_ms,
        locked,
        supported: true,
    })
}

/// Reads the description of this login session. It contains no input, windows or screen
/// content and should need no permission.
#[cfg(target_os = "macos")]
mod mac_session {
    use std::ffi::{c_char, c_void, CStr};

    type Ref = *const c_void;
    const UTF8: u32 = 0x0800_0100;
    const NUMBER_INT: isize = 9;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGSessionCopyCurrentDictionary() -> Ref;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringCreateWithCString(allocator: Ref, text: *const c_char, encoding: u32) -> Ref;
        fn CFDictionaryGetValue(dictionary: Ref, key: Ref) -> Ref;
        fn CFGetTypeID(value: Ref) -> usize;
        fn CFBooleanGetTypeID() -> usize;
        fn CFBooleanGetValue(value: Ref) -> u8;
        fn CFNumberGetTypeID() -> usize;
        fn CFNumberGetValue(number: Ref, kind: isize, value: *mut c_void) -> u8;
        fn CFRelease(value: Ref);
    }

    /// Locked, or another account is in front. An unreadable state is not a lock.
    pub(super) fn locked() -> bool {
        // SAFETY: the dictionary may be null, and this function owns and releases it.
        unsafe {
            let session = CGSessionCopyCurrentDictionary();
            if session.is_null() {
                return false;
            }
            // The lock key is usually missing while the session is unlocked.
            let locked = flag(session, c"CGSSessionScreenIsLocked") == Some(true)
                || flag(session, c"kCGSSessionOnConsoleKey") == Some(false);
            CFRelease(session);
            locked
        }
    }

    /// # Safety
    /// `session` must be a live dictionary.
    unsafe fn flag(session: Ref, name: &CStr) -> Option<bool> {
        // SAFETY: the key is released here. The value belongs to the dictionary, and its
        // type is checked before it is read.
        unsafe {
            let key = CFStringCreateWithCString(std::ptr::null(), name.as_ptr(), UTF8);
            if key.is_null() {
                return None;
            }
            let value = CFDictionaryGetValue(session, key);
            CFRelease(key);
            if value.is_null() {
                return None;
            }
            let kind = CFGetTypeID(value);
            if kind == CFBooleanGetTypeID() {
                return Some(CFBooleanGetValue(value) != 0);
            }
            if kind != CFNumberGetTypeID() {
                return None;
            }
            let mut number: i32 = 0;
            (CFNumberGetValue(value, NUMBER_INT, (&raw mut number).cast()) != 0)
                .then_some(number != 0)
        }
    }
}

#[cfg(any(windows, test))]
fn elapsed_input_ms(now: u32, last_input: u32) -> u64 {
    u64::from(now.wrapping_sub(last_input))
}

#[cfg(any(windows, test))]
fn session_unavailable(state: i32, flags: i32) -> Option<bool> {
    // WTSActive = 0, WTS_SESSIONSTATE_LOCK = 0, UNLOCK = 1 (Windows 8+).
    // Tauri's supported Windows versions do not include Windows 7, where the
    // documented flag values were reversed. Unknown is never treated as active.
    match flags {
        0 => Some(true),
        1 => Some(state != 0),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_clock_survives_tick_wrap() {
        assert_eq!(elapsed_input_ms(1000, 800), 200);
        assert_eq!(elapsed_input_ms(20, u32::MAX - 79), 100);
    }

    #[test]
    fn only_active_unlocked_sessions_are_available() {
        assert_eq!(session_unavailable(0, 1), Some(false));
        assert_eq!(session_unavailable(0, 0), Some(true));
        assert_eq!(session_unavailable(4, 1), Some(true)); // WTSDisconnected
        assert_eq!(session_unavailable(0, -1), None);
    }

    #[test]
    fn wire_fields_are_camel_case() {
        let value = serde_json::to_value(UserPresence {
            idle_ms: 1234,
            locked: true,
            supported: true,
        })
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!({ "idleMs": 1234, "locked": true, "supported": true })
        );
    }
}
