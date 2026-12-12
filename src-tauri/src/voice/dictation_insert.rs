//! Direct insert is deliberately limited to native edit controls. No simulated typing,
//! clipboard replacement, Enter or focus switch. Other controls get explicit Copy.
#[cfg(windows)]
pub use native::*;

#[cfg(not(windows))]
pub struct Target;
#[cfg(not(windows))]
pub fn current() -> Result<Option<Target>, ()> {
    Ok(None)
}
#[cfg(not(windows))]
pub fn deliver(_: Target, _: &str) -> bool {
    false
}
#[cfg(not(windows))]
pub fn foreground_center() -> Option<(f64, f64)> {
    None
}

#[cfg(windows)]
mod native {
    use windows_sys::Win32::{
        Foundation::{HWND, RECT},
        UI::{
            Controls::{EM_GETPASSWORDCHAR, EM_GETSEL, EM_REPLACESEL},
            Input::KeyboardAndMouse::IsWindowEnabled,
            WindowsAndMessaging::*,
        },
    };

    #[derive(PartialEq, Eq)]
    pub struct Target {
        top: usize,
        field: usize,
        process: u32,
        selection: usize,
    }

    pub fn foreground_center() -> Option<(f64, f64)> {
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(GetForegroundWindow(), &mut rect) } == 0 {
            return None;
        }
        Some((
            (rect.left as f64 + rect.right as f64) / 2.,
            (rect.top as f64 + rect.bottom as f64) / 2.,
        ))
    }

    fn message(field: HWND, msg: u32, w: usize, l: isize) -> Option<usize> {
        let mut result = 0;
        let ok = unsafe {
            SendMessageTimeoutW(
                field,
                msg,
                w,
                l,
                SMTO_ABORTIFHUNG | SMTO_BLOCK,
                150,
                &mut result,
            )
        };
        (ok != 0).then_some(result)
    }

    // Err means a known private field. None means the target cannot be proved safe.
    pub fn current() -> Result<Option<Target>, ()> {
        if crate::presence::session_locked() {
            return Err(());
        }
        unsafe {
            let top = GetForegroundWindow();
            let mut process = 0;
            let thread = GetWindowThreadProcessId(top, &mut process);
            let mut info = GUITHREADINFO {
                cbSize: size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            if thread == 0
                || process == std::process::id()
                || GetGUIThreadInfo(thread, &mut info) == 0
                || info.hwndActive != top
                || info.hwndFocus.is_null()
            {
                return Ok(None);
            }
            let field = info.hwndFocus;
            let mut name = [0; 64];
            let count = GetClassNameW(field, name.as_mut_ptr(), name.len() as i32);
            let class = String::from_utf16_lossy(&name[..count as usize]).to_ascii_lowercase();
            if !matches!(
                class.as_str(),
                "edit" | "richedit20w" | "richedit50w" | "richeditd2dpt"
            ) {
                return Ok(None);
            }
            let style = GetWindowLongW(field, GWL_STYLE);
            if style & ES_PASSWORD != 0 || message(field, EM_GETPASSWORDCHAR, 0, 0) != Some(0) {
                return Err(());
            }
            let mut field_process = 0;
            GetWindowThreadProcessId(field, &mut field_process);
            if process != field_process
                || style & ES_READONLY != 0
                || IsWindowEnabled(field) == 0
                || IsWindowVisible(field) == 0
                || IsWindowUnicode(field) == 0
            {
                return Ok(None);
            }
            // Packed selection cannot represent offsets above 65535. Never replace a selection.
            let Some(selection) = message(field, EM_GETSEL, 0, 0) else {
                return Ok(None);
            };
            if !plain_caret(selection) || GetForegroundWindow() != top {
                return Ok(None);
            }
            Ok(Some(Target {
                top: top as usize,
                field: field as usize,
                process,
                selection,
            }))
        }
    }

    fn plain_caret(selection: usize) -> bool {
        selection < u32::MAX as usize && selection >> 16 == selection & 0xffff
    }

    pub fn deliver(target: Target, text: &str) -> bool {
        if text.is_empty() || text.len() > 65_535 || text.contains('\0') {
            return false;
        }
        let wide: Vec<u16> = text.encode_utf16().chain([0]).collect();
        if current().ok().flatten().as_ref() != Some(&target) {
            return false;
        }
        message(
            target.field as HWND,
            EM_REPLACESEL,
            1,
            wide.as_ptr() as isize,
        )
        .is_some()
    }

    #[test]
    fn rejects_selected_text_and_ambiguous_offsets() {
        assert!(plain_caret(0));
        assert!(plain_caret(0x0010_0010));
        assert!(!plain_caret(0x0011_0010));
        assert!(!plain_caret(u32::MAX as usize));
        assert!(!plain_caret(usize::MAX));
    }
}
