//! One foreground click per Windows consent. No shell, scripts, keyboard data or
//! persistent privileged endpoint. The normal launcher holds the grant event
//! while the Host re-checks its original physical-input authority after UAC.
use std::ffi::OsString;
use std::io::{self, Write};
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
    Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY},
    System::{
        Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE},
        StationsAndDesktops::*,
        Threading::*,
    },
    UI::{HiDpi::*, Input::KeyboardAndMouse::*, Shell::*, WindowsAndMessaging::*},
};

const INVALID: i32 = 40;
const CANCELLED: i32 = 41;
const STALE: i32 = 42;
const BLOCKED: i32 = 43;
const PARTIAL: i32 = 44;
const EXPIRED: i32 = 45;
const UNKNOWN: i32 = 46;

struct Click {
    hwnd: HWND,
    pid: u32,
    point: POINT,
    bounds: [i32; 4],
    down: u32,
    up: u32,
    double: bool,
}

impl Click {
    fn parse(args: &[String]) -> Option<Self> {
        let [nonce, hwnd, pid, x, y, left, top, right, bottom, action] = args else {
            return None;
        };
        if nonce.len() != 32 || !nonce.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let (down, up) = match action.as_str() {
            "click" | "double-click" => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            "right-click" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            "middle-click" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
            _ => return None,
        };
        let hwnd = hwnd.parse::<usize>().ok()? as HWND;
        let pid = pid.parse().ok()?;
        let point = POINT {
            x: x.parse().ok()?,
            y: y.parse().ok()?,
        };
        let bounds = [
            left.parse().ok()?,
            top.parse().ok()?,
            right.parse().ok()?,
            bottom.parse().ok()?,
        ];
        if hwnd.is_null()
            || pid == 0
            || !(bounds[0]..bounds[2]).contains(&point.x)
            || !(bounds[1]..bounds[3]).contains(&point.y)
        {
            return None;
        }
        Some(Self {
            hwnd,
            pid,
            point,
            bounds,
            down,
            up,
            double: action == "double-click",
        })
    }

    fn current(&self) -> bool {
        unsafe {
            let mut pid = 0;
            let mut frame = RECT::default();
            if GetForegroundWindow() != self.hwnd
                || GetWindowThreadProcessId(self.hwnd, &mut pid) == 0
                || pid != self.pid
                || GetAncestor(WindowFromPoint(self.point), GA_ROOT) != self.hwnd
                || !default_desktop()
                || !elevated(pid)
            {
                return false;
            }
            if DwmGetWindowAttribute(
                self.hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                (&mut frame as *mut RECT).cast(),
                size_of::<RECT>() as u32,
            ) != 0
                && GetWindowRect(self.hwnd, &mut frame) == 0
            {
                return false;
            }
            self.bounds == [frame.left, frame.top, frame.right, frame.bottom]
        }
    }

    fn send(&self) -> i32 {
        unsafe {
            let x = absolute(
                self.point.x,
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN),
            );
            let y = absolute(
                self.point.y,
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CYVIRTUALSCREEN),
            );
            let (Some(dx), Some(dy)) = (x, y) else {
                return STALE;
            };
            let mouse = |flags| INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx,
                        dy,
                        dwFlags: flags,
                        ..Default::default()
                    },
                },
            };
            let events = [
                mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
                mouse(self.down),
                mouse(self.up),
                mouse(self.down),
                mouse(self.up),
            ];
            let count = if self.double { 5 } else { 3 };
            if !self.current() {
                return STALE;
            }
            if [
                VK_ESCAPE, VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_CONTROL, VK_MENU, VK_SHIFT,
                VK_LWIN, VK_RWIN,
            ]
            .iter()
            .any(|key| GetAsyncKeyState(*key as i32) < 0)
            {
                return CANCELLED;
            }
            let size = size_of::<INPUT>() as i32;
            let sent = SendInput(count, events.as_ptr(), size);
            if sent == 2 || sent == 4 {
                SendInput(1, &events[2], size);
            }
            delivery(sent, count)
        }
    }
}

fn delivery(sent: u32, count: u32) -> i32 {
    if sent == count {
        0
    } else if sent == 0 {
        BLOCKED
    } else {
        PARTIAL
    }
}

fn absolute(point: i32, origin: i32, extent: i32) -> Option<i32> {
    let offset = i64::from(point) - i64::from(origin);
    (0..i64::from(extent))
        .contains(&offset)
        .then(|| ((offset * 65536 + 32768) / i64::from(extent)) as i32)
}

fn default_desktop() -> bool {
    unsafe {
        let desktop = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desktop.is_null() {
            return false;
        }
        let mut name = [0u16; 64];
        let mut bytes = 0;
        let ok = GetUserObjectInformationW(
            desktop,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            size_of_val(&name) as u32,
            &mut bytes,
        );
        CloseDesktop(desktop);
        ok != 0
            && String::from_utf16_lossy(&name)
                .trim_end_matches('\0')
                .eq_ignore_ascii_case("default")
    }
}

fn elevated(pid: u32) -> bool {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return false;
        }
        let mut token = null_mut();
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        CloseHandle(process);
        if opened == 0 {
            return false;
        }
        let mut info = TOKEN_ELEVATION::default();
        let mut bytes = 0;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            (&mut info as *mut TOKEN_ELEVATION).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut bytes,
        );
        CloseHandle(token);
        ok != 0 && info.TokenIsElevated != 0
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn request(args: &[String], grant: HANDLE) -> i32 {
    let Ok(path) = std::env::current_exe() else {
        return INVALID;
    };
    let file: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let parameters = wide(&format!("--bypilot-approved-click {}", args.join(" ")));
    let verb = wide("runas");
    let mut launch = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpFile: file.as_ptr(),
        lpVerb: verb.as_ptr(),
        lpParameters: parameters.as_ptr(),
        nShow: SW_HIDE,
        ..Default::default()
    };
    unsafe {
        let apartment = (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32;
        if CoInitializeEx(null(), apartment) < 0 {
            return BLOCKED;
        }
        let launched = ShellExecuteExW(&mut launch);
        let error = GetLastError();
        CoUninitialize();
        if launched == 0 {
            return if error == ERROR_CANCELLED {
                CANCELLED
            } else {
                BLOCKED
            };
        }
        if launch.hProcess.is_null() {
            return BLOCKED;
        }
        let mut line = String::new();
        let mut code = UNKNOWN as u32;
        if io::stdout().write_all(b"ready\n").is_err()
            || io::stdout().flush().is_err()
            || io::stdin().read_line(&mut line).is_err()
            || line != "allow\n"
            || SetEvent(grant) == 0
        {
            code = EXPIRED as u32;
        } else if WaitForSingleObject(launch.hProcess, 6000) == WAIT_OBJECT_0 {
            GetExitCodeProcess(launch.hProcess, &mut code);
        }
        CloseHandle(launch.hProcess);
        code as i32
    }
}

pub fn run(approved: bool, args: impl Iterator<Item = OsString>) -> i32 {
    let Some(args) = args
        .map(|a| a.into_string().ok())
        .collect::<Option<Vec<_>>>()
    else {
        return INVALID;
    };
    let Some(click) = Click::parse(&args) else {
        return INVALID;
    };
    let name = wide(&format!("Local\\BycodaByPilot-{}", args[0]));
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        if approved {
            if !elevated(std::process::id()) {
                return BLOCKED;
            }
            let grant = OpenEventW(SYNCHRONIZATION_SYNCHRONIZE, 0, name.as_ptr());
            if grant.is_null() {
                return EXPIRED;
            }
            let allowed = WaitForSingleObject(grant, 5000) == WAIT_OBJECT_0;
            CloseHandle(grant);
            return if allowed { click.send() } else { EXPIRED };
        }
        if !click.current() {
            return STALE;
        }
        let grant = CreateEventW(null(), 0, 0, name.as_ptr());
        if grant.is_null() {
            return BLOCKED;
        }
        let result = if GetLastError() == ERROR_ALREADY_EXISTS {
            INVALID
        } else {
            request(&args, grant)
        };
        CloseHandle(grant);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_bounded_clicks_are_accepted() {
        let mut args: Vec<String> =
            "0123456789abcdef0123456789abcdef 123 42 -100 0 -101 -1 0 10 click"
                .split_whitespace()
                .map(String::from)
                .collect();
        for action in ["click", "double-click", "middle-click", "right-click"] {
            args[9] = action.into();
            assert!(Click::parse(&args).is_some());
        }
        for (index, bad) in [
            (0, "file"),
            (1, "0"),
            (2, "0"),
            (3, "0"),
            (4, "10"),
            (5, "-99"),
            (6, "1"),
            (7, "-100"),
            (8, "0"),
            (9, "press"),
            (9, "click --other"),
        ] {
            let mut input = args.clone();
            input[index] = bad.into();
            assert!(Click::parse(&input).is_none());
        }
        args.push("extra".into());
        assert!(Click::parse(&args).is_none());
    }

    #[test]
    fn virtual_desktop_and_partial_clicks() {
        assert_eq!(absolute(-1920, -1920, 3840), Some(8));
        assert_eq!(absolute(1920, -1920, 3840), None);
        assert_eq!(absolute(0, 0, 0), None);
        assert_eq!(delivery(0, 5), BLOCKED);
        for sent in 1..5 {
            assert_eq!(delivery(sent, 5), PARTIAL);
        }
        assert_eq!(delivery(5, 5), 0);
    }
}
