use super::{Mark, Target};
use std::{
    cell::RefCell,
    path::Path,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::{
    w,
    Win32::{
        Foundation::{CloseHandle, HWND, POINT, RECT},
        Graphics::{
            Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
            Gdi::*,
        },
        System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        },
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

mod paint;

const CHANGED: &str = "The foreground window changed. Observe it again.";
const UNAVAILABLE: &str = "The foreground window is unavailable.";
const DRAW_FAILED: &str = "The screen marker could not be displayed.";

fn current() -> Option<(HWND, u32)> {
    let mut pid = 0;
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null()
            || IsWindowVisible(hwnd) == 0
            || IsIconic(hwnd) != 0
            || GetWindowThreadProcessId(hwnd, &mut pid) == 0
            || pid == 0
        {
            return None;
        }
        Some((hwnd, pid))
    }
}

/// The executable of a process.
fn image_name(pid: u32) -> Option<String> {
    let mut path = vec![0; 32768];
    let mut count = path.len() as u32;
    // SAFETY: the buffer outlives the call and `count` holds its length; the handle is closed.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut count);
        CloseHandle(process);
        if ok == 0 {
            return None;
        }
    }
    let path = String::from_utf16(&path[..count as usize]).ok()?;
    Some(Path::new(&path).file_name()?.to_str()?.to_owned())
}

/// The Host names a Store app by its own process, not by the frame process that owns its window.
fn store_app(frame: HWND) -> Option<String> {
    let mut pid = 0;
    // SAFETY: a read-only window search; a stale handle returns null.
    unsafe {
        let content = FindWindowExW(frame, null_mut(), w!("Windows.UI.Core.CoreWindow"), null());
        if content.is_null() || GetWindowThreadProcessId(content, &mut pid) == 0 {
            return None;
        }
    }
    image_name(pid)
}

pub(super) fn foreground() -> Result<Target, String> {
    if crate::presence::session_locked() {
        return Err(UNAVAILABLE.into());
    }
    let (hwnd, pid) = current().ok_or(UNAVAILABLE)?;
    let mut app = image_name(pid).ok_or(UNAVAILABLE)?;
    if app.eq_ignore_ascii_case("ApplicationFrameHost.exe") {
        app = store_app(hwnd).unwrap_or(app);
    }
    if current() != Some((hwnd, pid)) {
        return Err(CHANGED.into());
    }
    Ok(Target {
        app,
        window_id: (hwnd as usize).to_string(),
        pid: pid.to_string(),
    })
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Bounds {
    left: i32,
    top: i32,
    width: i32,
    height: i32,
}

impl Bounds {
    fn read(hwnd: HWND) -> Option<Self> {
        let mut rect = RECT::default();
        unsafe {
            // DWM excludes the invisible resize border included by GetWindowRect.
            if DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                (&mut rect as *mut RECT).cast(),
                size_of::<RECT>() as u32,
            ) < 0
                && GetWindowRect(hwnd, &mut rect) == 0
            {
                return None;
            }
        }
        let width = rect.right.checked_sub(rect.left)?;
        let height = rect.bottom.checked_sub(rect.top)?;
        (width > 0 && height > 0).then_some(Self {
            left: rect.left,
            top: rect.top,
            width,
            height,
        })
    }

    fn point(self, mark: &Mark) -> Result<POINT, String> {
        // A scaled screenshot may be rounded to whole pixels but cannot change shape.
        let ratio =
            (self.width as f64 * mark.height as f64) / (self.height as f64 * mark.width as f64);
        if (ratio - 1.0).abs() > 0.025 {
            return Err(CHANGED.into());
        }
        Ok(POINT {
            x: self.left + (mark.x * (self.width - 1) as f64).round() as i32,
            y: self.top + (mark.y * (self.height - 1) as f64).round() as i32,
        })
    }
}

struct Marker {
    owner: String,
    popup: HWND,
    target: (HWND, u32),
    bounds: Bounds,
    started: Instant,
}

impl Drop for Marker {
    fn drop(&mut self) {
        unsafe {
            KillTimer(self.popup, 1);
            DestroyWindow(self.popup);
        }
    }
}

thread_local! {
    // Window and timer callbacks are all on Tauri's UI thread. The popup is never an
    // application webview and cannot receive input, run scripts or dispatch commands.
    static ACTIVE: RefCell<Option<Marker>> = const { RefCell::new(None) };
}

fn remove_if(matches: impl FnOnce(&Marker) -> bool) {
    let previous = ACTIVE.with_borrow_mut(|slot| slot.take_if(|marker| matches(marker)));
    // DestroyWindow can dispatch messages synchronously; release the borrow first.
    drop(previous);
}

pub(super) fn clear(owner: &str) {
    remove_if(|marker| marker.owner == owner);
}

fn popup() -> Result<HWND, String> {
    let window = unsafe {
        CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_LAYERED,
            w!("STATIC"),
            null(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            null_mut(),
            null(),
        )
    };
    if window.is_null() {
        return Err(DRAW_FAILED.into());
    }
    // Best-effort: exclude the floating marker overlay from screen/window captures
    // so screenshots never capture ByPilot's own arrow/label overlay.
    unsafe {
        let _ = SetWindowDisplayAffinity(window, WDA_EXCLUDEFROMCAPTURE);
    }
    Ok(window)
}

unsafe extern "system" fn expire(hwnd: HWND, _: u32, _: usize, _: u32) {
    remove_if(|marker| {
        marker.popup == hwnd
            && (marker.started.elapsed() >= Duration::from_secs(6)
                || current() != Some(marker.target)
                || Bounds::read(marker.target.0) != Some(marker.bounds))
    });
}

pub(super) fn show(owner: &str, mark: Option<Mark>) -> Result<(), String> {
    let Some(mark) = mark else {
        clear(owner);
        return Ok(());
    };
    let target = current().ok_or(UNAVAILABLE)?;
    let (hwnd, pid) = target;
    if (hwnd as usize).to_string() != mark.window_id
        || pid.to_string() != mark.pid
        || crate::presence::session_locked()
    {
        return Err(CHANGED.into());
    }
    let bounds = Bounds::read(hwnd).ok_or(UNAVAILABLE)?;
    let point = bounds.point(&mark)?;
    let mut monitor = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let display = MonitorFromPoint(point, MONITOR_DEFAULTTONULL);
        if display.is_null() || GetMonitorInfoW(display, &mut monitor) == 0 {
            return Err("The requested point is outside the visible desktop.".into());
        }
        let image = paint::render(
            point,
            monitor.rcMonitor,
            GetDpiForWindow(hwnd),
            mark.label.as_deref(),
        )?;
        let popup = popup()?;
        let marker = Marker {
            owner: owner.into(),
            popup,
            target,
            bounds,
            started: Instant::now(),
        };
        image.install(popup)?;
        if current() != Some(target) || Bounds::read(hwnd) != Some(bounds) {
            return Err(CHANGED.into());
        }
        if SetTimer(popup, 1, 50, Some(expire)) == 0
            || SetWindowPos(
                popup,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW,
            ) == 0
        {
            return Err(DRAW_FAILED.into());
        }
        drop(ACTIVE.replace(Some(marker)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_pointer_is_nonactivating_and_cleanup_is_scoped_to_its_owner() {
        let monitor = RECT {
            left: 0,
            top: 0,
            right: 800,
            bottom: 600,
        };
        let surface = paint::render(POINT { x: 40, y: 40 }, monitor, 96, None).unwrap();
        let hidden = popup().unwrap();
        let marker = Marker {
            owner: "first".into(),
            popup: hidden,
            target: (null_mut(), 0),
            bounds: Bounds {
                left: 0,
                top: 0,
                width: 800,
                height: 600,
            },
            started: Instant::now(),
        };
        surface.install(hidden).unwrap();
        let styles = unsafe { GetWindowLongW(hidden, GWL_EXSTYLE) as u32 };
        for flag in [WS_EX_NOACTIVATE, WS_EX_TRANSPARENT, WS_EX_LAYERED] {
            assert_ne!(styles & flag, 0);
        }
        ACTIVE.replace(Some(marker));
        clear("second");
        assert_ne!(unsafe { IsWindow(hidden) }, 0);
        clear("first");
        assert_eq!(unsafe { IsWindow(hidden) }, 0);
    }

    #[test]
    fn scaled_screens_preserve_edges_and_reject_changed_aspect() {
        let bounds = Bounds {
            left: -1920,
            top: -150,
            width: 1920,
            height: 1080,
        };
        let mut mark = Mark {
            window_id: "10".into(),
            pid: "20".into(),
            width: 960,
            height: 540,
            x: 0.0,
            y: 1.0,
            label: None,
        };
        let point = bounds.point(&mark).unwrap();
        assert_eq!((point.x, point.y), (-1920, 929));
        mark.x = 1.0;
        assert_eq!(bounds.point(&mark).unwrap().x, -1);
        mark.height = 720;
        assert!(bounds.point(&mark).is_err());
    }
}
