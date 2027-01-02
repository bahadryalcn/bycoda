//! Ends a process tree that the Host started, in one step and without a helper process.
//!
//! PID reuse: a process is only signalled through an open handle whose start time was checked,
//! and the handles stay open to the end. Windows cannot recycle a PID while a handle to it is
//! open, so a process whose own record names a held PID as its parent is a real child, unless it
//! is older than that parent, which marks an orphan of the PID's previous owner. Nothing is
//! signalled until the whole tree has been opened and verified. The tree is read again after
//! each round, because a process may start a child while it is being stopped.
//!
//! Git Bash replaces a process by starting its successor and exiting, so what `npm run dev` starts
//! there names a parent that is gone. Such a process still holds the console that Windows created
//! for the Host's hidden shell. A console is only joined by inheritance (or on purpose), so its
//! members belong to the tree. A program without a console, such as a browser that a server
//! opened, and a process that detached itself are not members.
use napi::{bindgen_prelude::AsyncTask, Env, Task};
use napi_derive::napi;

#[napi(object)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowsProcessIdentity {
    pub pid: u32,
    pub started_at: String,
}

#[napi(object)]
pub struct WindowsTreeTermination {
    /// Verified identities of processes the Host started. Anything else is found through them.
    pub roots: Vec<WindowsProcessIdentity>,
    /// False ends only `roots`.
    pub tree: bool,
    /// Skip the close request that a process with a window gets first.
    pub force: bool,
    pub grace_ms: u32,
}

#[napi(object)]
#[derive(Debug)]
pub struct WindowsTreeTerminationResult {
    /// Ports the tree listened on just before it was signalled; absent when unreadable.
    pub ports: Option<Vec<u32>>,
    pub stopped: Vec<WindowsProcessIdentity>,
    pub alive: Vec<WindowsProcessIdentity>,
}

pub struct WindowsTreeTerminationTask(WindowsTreeTermination);

impl Task for WindowsTreeTerminationTask {
    type Output = WindowsTreeTerminationResult;
    type JsValue = WindowsTreeTerminationResult;
    fn compute(&mut self) -> napi::Result<Self::Output> {
        #[cfg(windows)]
        return windows::terminate(&self.0, windows::parents).map_err(napi::Error::from_reason);
        #[cfg(not(windows))]
        {
            let _ = &self.0;
            Err(napi::Error::from_reason(
                "Windows process termination is unavailable",
            ))
        }
    }
    fn resolve(&mut self, _: Env, result: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(result)
    }
}

#[napi]
pub fn windows_terminate_tree(
    request: WindowsTreeTermination,
) -> AsyncTask<WindowsTreeTerminationTask> {
    AsyncTask::new(WindowsTreeTerminationTask(request))
}

pub struct WindowsConsoleMembersTask(WindowsProcessIdentity);

impl Task for WindowsConsoleMembersTask {
    type Output = Vec<WindowsProcessIdentity>;
    type JsValue = Vec<WindowsProcessIdentity>;
    fn compute(&mut self) -> napi::Result<Self::Output> {
        #[cfg(windows)]
        return windows::console_members(&self.0).map_err(napi::Error::from_reason);
        #[cfg(not(windows))]
        {
            let _ = &self.0;
            Err(napi::Error::from_reason("Windows consoles are unavailable"))
        }
    }
    fn resolve(&mut self, _: Env, result: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(result)
    }
}

/// The other processes on the console that Windows created for this process. Empty when it has no
/// console of its own or is gone.
#[napi]
pub fn windows_console_members(
    root: WindowsProcessIdentity,
) -> AsyncTask<WindowsConsoleMembersTask> {
    AsyncTask::new(WindowsConsoleMembersTask(root))
}

#[cfg(windows)]
mod windows {
    use super::{WindowsProcessIdentity, WindowsTreeTermination, WindowsTreeTerminationResult};
    use std::collections::{BTreeSet, HashMap, HashSet};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::time::{Duration, Instant};
    use windows_sys::Wdk::System::Threading::{
        NtQueryInformationProcess, ProcessBasicInformation, PROCESSINFOCLASS,
    };
    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_INVALID_PARAMETER, FILETIME, HWND, INVALID_HANDLE_VALUE, LPARAM,
        WAIT_OBJECT_0,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, TerminateProcess, WaitForSingleObject,
        PROCESS_BASIC_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        PROCESS_TERMINATE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowLongW, GetWindowThreadProcessId, IsWindowVisible,
        PostMessageW, GWL_STYLE, GW_OWNER, WM_CLOSE, WS_DISABLED,
    };

    /// How long killed processes get to disappear before they are reported as alive.
    const EXIT_WAIT: Duration = Duration::from_secs(3);
    const MAX_ROUNDS: usize = 10;
    /// `ProcessConsoleHostProcess`, which windows-sys does not name.
    const CONSOLE_HOST: PROCESSINFOCLASS = 49;
    /// From the FILETIME epoch to the one of the Host's start times.
    const EPOCH_TICKS: u64 = 504_911_232_000_000_000;

    struct Held {
        pid: u32,
        ticks: u64,
        parent: u32,
        handle: OwnedHandle,
    }

    enum Opened {
        Held(Held),
        Gone,
        Unverified,
    }

    impl Held {
        fn exited(&self, wait: Duration) -> bool {
            exited(&self.handle, wait)
        }
        fn identity(&self) -> WindowsProcessIdentity {
            WindowsProcessIdentity {
                pid: self.pid,
                started_at: self.ticks.to_string(),
            }
        }
        /// Asks the main window to close; false when there is none that could.
        fn ask(&self) -> bool {
            let mut search = (self.pid, std::ptr::null_mut::<core::ffi::c_void>());
            // SAFETY: the callback runs only during this call, with a pointer to `search`.
            unsafe {
                EnumWindows(Some(main_window), &raw mut search as LPARAM);
                let window = search.1;
                !window.is_null()
                    && GetWindowLongW(window, GWL_STYLE) as u32 & WS_DISABLED == 0
                    && PostMessageW(window, WM_CLOSE, 0, 0) != 0
            }
        }
        fn kill(&self) {
            // SAFETY: the handle is open and has terminate access. A failure shows as alive.
            unsafe { TerminateProcess(self.handle.as_raw_handle() as _, u32::MAX) };
        }
    }

    unsafe extern "system" fn main_window(window: HWND, search: LPARAM) -> i32 {
        // SAFETY: `ask` passes a pointer to its own live pair.
        let (pid, found) = unsafe { &mut *(search as *mut (u32, HWND)) };
        let mut owner = 0;
        // SAFETY: plain queries about a window handle the system just supplied.
        let main = unsafe {
            GetWindowThreadProcessId(window, &mut owner);
            owner == *pid && GetWindow(window, GW_OWNER).is_null() && IsWindowVisible(window) != 0
        };
        if main {
            *found = window;
        }
        i32::from(!main)
    }

    fn exited(handle: &OwnedHandle, wait: Duration) -> bool {
        let ms = wait.as_millis().min(60_000) as u32;
        // SAFETY: the handle is open and has synchronize access.
        unsafe { WaitForSingleObject(handle.as_raw_handle() as _, ms) == WAIT_OBJECT_0 }
    }

    fn open_with(pid: u32, access: u32) -> Result<OwnedHandle, u32> {
        // SAFETY: the returned handle is checked and owned here alone.
        unsafe {
            let handle = OpenProcess(access, 0, pid);
            if handle.is_null() {
                Err(GetLastError())
            } else {
                Ok(OwnedHandle::from_raw_handle(handle as _))
            }
        }
    }

    fn open(pid: u32) -> Opened {
        let query = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;
        let handle = match open_with(pid, query | PROCESS_TERMINATE) {
            Ok(handle) => handle,
            Err(ERROR_INVALID_PARAMETER) => return Opened::Gone,
            // A process that already ended refuses the access to end it.
            Err(_) => {
                return match open_with(pid, query) {
                    Ok(handle) if exited(&handle, Duration::ZERO) => Opened::Gone,
                    Err(ERROR_INVALID_PARAMETER) => Opened::Gone,
                    _ => Opened::Unverified,
                }
            }
        };
        if exited(&handle, Duration::ZERO) {
            return Opened::Gone;
        }
        let [mut created, mut ended, mut kernel, mut user] = [FILETIME::default(); 4];
        // SAFETY: plain data, for which zero is valid.
        let mut basic: PROCESS_BASIC_INFORMATION = unsafe { std::mem::zeroed() };
        // SAFETY: every pointer is to a live local of the size that is passed.
        let known = unsafe {
            GetProcessTimes(
                handle.as_raw_handle() as _,
                &mut created,
                &mut ended,
                &mut kernel,
                &mut user,
            ) != 0
                && NtQueryInformationProcess(
                    handle.as_raw_handle() as _,
                    ProcessBasicInformation,
                    (&raw mut basic).cast(),
                    std::mem::size_of::<PROCESS_BASIC_INFORMATION>() as u32,
                    std::ptr::null_mut(),
                ) >= 0
        };
        let filetime = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        match filetime.checked_add(EPOCH_TICKS) {
            Some(ticks) if known => Opened::Held(Held {
                pid,
                ticks,
                parent: basic.InheritedFromUniqueProcessId as u32,
                handle,
            }),
            _ => Opened::Unverified,
        }
    }

    /// The process that serves the console of this one; None without a console.
    fn console_host(handle: &OwnedHandle) -> Option<u32> {
        let mut host = 0usize;
        // SAFETY: the handle is open with query access and the pointer is to a live local.
        let known = unsafe {
            NtQueryInformationProcess(
                handle.as_raw_handle() as _,
                CONSOLE_HOST,
                (&raw mut host).cast(),
                std::mem::size_of::<usize>() as u32,
                std::ptr::null_mut(),
            ) >= 0
        };
        // The two low bits are flags.
        (known && host & !3 != 0).then_some((host & !3) as u32)
    }

    /// The held host of the console that Windows created for this process. An inherited console
    /// is older than the process: it belongs to whoever started it, and proves nothing. Holding
    /// the host keeps its PID from naming another console.
    fn own_console(entry: &Held) -> Option<Held> {
        match open(console_host(&entry.handle)?) {
            Opened::Held(host) if host.ticks >= entry.ticks => Some(host),
            _ => None,
        }
    }

    fn on_console(pid: u32, hosts: &[Held]) -> bool {
        open_with(pid, PROCESS_QUERY_LIMITED_INFORMATION)
            .ok()
            .and_then(|handle| console_host(&handle))
            .is_some_and(|host| hosts.iter().any(|known| known.pid == host))
    }

    pub fn console_members(
        root: &WindowsProcessIdentity,
    ) -> Result<Vec<WindowsProcessIdentity>, String> {
        let root = match open(root.pid) {
            Opened::Held(entry) if entry.ticks.to_string() == root.started_at => entry,
            _ => return Ok(Vec::new()),
        };
        let Some(console) = own_console(&root) else {
            return Ok(Vec::new());
        };
        let console = [console];
        let mut members = Vec::new();
        for (pid, _) in parents()? {
            if pid == root.pid || !on_console(pid, &console) {
                continue;
            }
            if let Opened::Held(entry) = open(pid) {
                // Its PID may have a new owner since the first look.
                if console_host(&entry.handle) == Some(console[0].pid) {
                    members.push(entry.identity());
                }
            }
        }
        Ok(members)
    }

    /// `(pid, parent pid)` of every process.
    pub fn parents() -> Result<Vec<(u32, u32)>, String> {
        // SAFETY: the snapshot is checked and owned here; the entry has its size set.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Err(
                    "The process table is unavailable; no further process was signalled.".into(),
                );
            }
            let snapshot = OwnedHandle::from_raw_handle(snapshot as _);
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut rows = Vec::new();
            let mut more = Process32FirstW(snapshot.as_raw_handle() as _, &mut entry);
            while more != 0 {
                rows.push((entry.th32ProcessID, entry.th32ParentProcessID));
                more = Process32NextW(snapshot.as_raw_handle() as _, &mut entry);
            }
            Ok(rows)
        }
    }

    fn wait(entries: &[&Held], limit: Duration) {
        let started = Instant::now();
        for entry in entries {
            entry.exited(limit.saturating_sub(started.elapsed()));
        }
    }

    pub fn terminate(
        request: &WindowsTreeTermination,
        parents: impl Fn() -> Result<Vec<(u32, u32)>, String>,
    ) -> Result<WindowsTreeTerminationResult, String> {
        let host = std::process::id();
        let mut held: Vec<Held> = Vec::new();
        let mut index: HashMap<u32, usize> = HashMap::new();
        let mut unverified: BTreeSet<u32> = BTreeSet::new();
        let mut signalled = false;
        let refuse = "A process birth identity in the selected tree is unavailable; no process was signalled.";
        for root in &request.roots {
            let birth = root.started_at.parse::<u64>().ok();
            let Some(birth) = birth.filter(|_| root.pid != 0) else {
                return Err("Process birth identity is unavailable; management is disabled".into());
            };
            if root.pid == host {
                return Err("The bycoda host process cannot be stopped".into());
            }
            match open(root.pid) {
                Opened::Unverified => return Err(refuse.into()),
                Opened::Held(entry) if entry.ticks == birth && !index.contains_key(&root.pid) => {
                    index.insert(root.pid, held.len());
                    held.push(entry);
                }
                _ => {}
            }
        }
        let mut ports = None;
        let mut done = 0;
        let mut consoles: Vec<Held> = Vec::new();
        let mut consoles_of = 0;
        for round in 0..MAX_ROUNDS {
            if held.is_empty() {
                break;
            }
            if request.tree {
                unverified.clear();
                let mut ignored = HashSet::new();
                let rows = parents()?;
                loop {
                    let before = held.len();
                    let found = held[consoles_of..].iter().filter_map(own_console);
                    consoles.extend(found.collect::<Vec<_>>());
                    consoles_of = held.len();
                    for &(pid, parent) in &rows {
                        if index.contains_key(&pid) || ignored.contains(&pid) {
                            continue;
                        }
                        let at = index.get(&parent).copied();
                        if at.is_none() && !on_console(pid, &consoles) {
                            continue;
                        }
                        let child = match open(pid) {
                            Opened::Held(child) => child,
                            Opened::Gone => {
                                ignored.insert(pid);
                                continue;
                            }
                            Opened::Unverified if !signalled => return Err(refuse.into()),
                            Opened::Unverified => {
                                unverified.insert(pid);
                                ignored.insert(pid);
                                continue;
                            }
                        };
                        // Its PID may have a new owner since the table was read.
                        let member = match at {
                            Some(at) => child.parent == parent && child.ticks >= held[at].ticks,
                            None => false,
                        };
                        if !member
                            && !console_host(&child.handle)
                                .is_some_and(|host| consoles.iter().any(|known| known.pid == host))
                        {
                            ignored.insert(pid);
                            continue;
                        }
                        if pid == host {
                            return Err("The selected process tree contains the host and cannot be stopped.".into());
                        }
                        index.insert(pid, held.len());
                        held.push(child);
                    }
                    if held.len() == before {
                        break;
                    }
                }
            }
            if held.len() == done {
                break;
            }
            if round == 0 {
                ports = crate::windows_listeners().ok().map(|rows| {
                    let own = rows.iter().filter(|row| index.contains_key(&row.pid));
                    let own: BTreeSet<u32> = own.map(|row| row.port).collect();
                    own.into_iter().collect()
                });
            }
            signalled = true;
            let new: Vec<&Held> = held[done..].iter().collect();
            if !request.force {
                let asked: Vec<&Held> = new.iter().copied().filter(|entry| entry.ask()).collect();
                wait(&asked, Duration::from_millis(request.grace_ms.into()));
            }
            for entry in &new {
                if !entry.exited(Duration::ZERO) {
                    entry.kill();
                }
            }
            wait(&new, EXIT_WAIT);
            done = held.len();
        }
        let (stopped, alive): (Vec<&Held>, Vec<&Held>) =
            held.iter().partition(|entry| entry.exited(Duration::ZERO));
        let identities = |entries: Vec<&Held>| entries.into_iter().map(Held::identity).collect();
        let mut alive: Vec<WindowsProcessIdentity> = identities(alive);
        alive.extend(unverified.into_iter().map(|pid| WindowsProcessIdentity {
            pid,
            started_at: String::new(),
        }));
        Ok(WindowsTreeTerminationResult {
            ports,
            stopped: identities(stopped),
            alive,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::process::{Child, Command, Stdio};

        /// Ends its own process also when the test fails.
        struct Owned(Child);
        impl Drop for Owned {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        impl Owned {
            fn start(command: &str) -> Self {
                let mut cmd = Command::new("cmd.exe");
                cmd.args(["/d", "/c", command]);
                cmd.stdin(Stdio::null()).stdout(Stdio::null());
                Self(cmd.stderr(Stdio::null()).spawn().unwrap())
            }
            fn running(&mut self) -> bool {
                self.0.try_wait().unwrap().is_none()
            }
            fn request(&self) -> WindowsTreeTermination {
                let Opened::Held(held) = open(self.0.id()) else {
                    panic!("own child is not readable");
                };
                WindowsTreeTermination {
                    roots: vec![held.identity()],
                    tree: true,
                    force: false,
                    grace_ms: 0,
                }
            }
        }
        const WAIT: &str = "ping -n 60 127.0.0.1";

        /// As Git Bash does: the process between the shell and the server is gone.
        #[test]
        fn ends_a_server_whose_parent_is_gone_but_which_holds_the_shells_console() {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, DETACHED_PROCESS};
            let hidden = |command: &str, flags: u32| {
                let mut cmd = Command::new("cmd.exe");
                cmd.raw_arg(format!("/d /c \"{command}\""));
                cmd.stdin(Stdio::null()).stdout(Stdio::null());
                Owned(
                    cmd.stderr(Stdio::null())
                        .creation_flags(flags)
                        .spawn()
                        .unwrap(),
                )
            };
            let command = format!("(cmd /d /c start /b {WAIT}) & {WAIT}");
            let mut server = hidden(&command, CREATE_NO_WINDOW);
            let mut other = hidden(&command, CREATE_NO_WINDOW);
            let mut detached = hidden("for /l %i in (0,0,1) do @rem", DETACHED_PROCESS);
            let request = server.request();
            let limit = Instant::now() + Duration::from_secs(20);
            let orphan = loop {
                let members = console_members(&request.roots[0]).unwrap();
                let rows = parents().unwrap();
                let gone = |pid: u32| {
                    let parent = rows.iter().find(|row| row.0 == pid).map(|row| row.1);
                    parent.is_some_and(|parent| !rows.iter().any(|row| row.0 == parent))
                };
                if let Some(orphan) = members.iter().find(|member| gone(member.pid)) {
                    break orphan.clone();
                }
                assert!(Instant::now() < limit, "no orphan: {members:?}");
                std::thread::sleep(Duration::from_millis(20));
            };
            let result = terminate(&request, parents).unwrap();
            assert!(result.alive.is_empty(), "{result:?}");
            assert!(result.stopped.contains(&orphan), "{result:?}");
            assert!(!server.running());
            assert!(other.running());
            assert!(detached.running());
            terminate(&other.request(), parents).unwrap();
        }

        #[test]
        fn an_inherited_console_proves_nothing() {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
            let mut cmd = Command::new("cmd.exe");
            cmd.raw_arg(format!("/d /c \"cmd /d /c {WAIT}\""));
            cmd.stdin(Stdio::null()).stdout(Stdio::null());
            let shell = Owned(cmd.creation_flags(CREATE_NO_WINDOW).spawn().unwrap());
            let root = shell.request().roots.remove(0);
            let limit = Instant::now() + Duration::from_secs(20);
            let child = loop {
                if let Some(child) = console_members(&root).unwrap().into_iter().next() {
                    break child;
                }
                assert!(Instant::now() < limit, "the child did not start");
                std::thread::sleep(Duration::from_millis(20));
            };
            assert_eq!(console_members(&child).unwrap(), []);
            terminate(&shell.request(), parents).unwrap();
        }

        #[test]
        fn ends_the_whole_tree_and_nothing_else() {
            let mut server = Owned::start(&format!("cmd /d /c {WAIT}"));
            let mut other = Owned::start(WAIT);
            let request = server.request();
            let id = server.0.id();
            let limit = Instant::now() + Duration::from_secs(20);
            let child = loop {
                let rows = parents().unwrap();
                let of = |pid| rows.iter().find(|row| row.1 == pid).map(|row| row.0);
                let Some(leaf) = of(id).and_then(of) else {
                    assert!(Instant::now() < limit, "the tree did not start");
                    std::thread::sleep(Duration::from_millis(20));
                    continue;
                };
                break leaf;
            };
            let result = terminate(&request, parents).unwrap();
            assert!(result.alive.is_empty(), "{result:?}");
            assert!(result.stopped.len() >= 3, "{result:?}");
            assert_eq!(result.stopped[0], request.roots[0]);
            assert!(result.stopped.iter().any(|entry| entry.pid == child));
            assert_eq!(result.ports, Some(vec![]));
            assert!(!server.running());
            assert!(other.running());
        }

        #[test]
        fn leaves_a_process_alone_when_its_pid_has_another_start_time() {
            let mut server = Owned::start(WAIT);
            let mut request = server.request();
            let birth: u64 = request.roots[0].started_at.parse().unwrap();
            request.roots[0].started_at = (birth - 1).to_string();
            let result = terminate(&request, parents).unwrap();
            assert!(result.stopped.is_empty() && result.alive.is_empty());
            assert!(server.running());
        }

        #[test]
        fn spares_a_process_that_the_table_only_names_as_a_child() {
            let mut orphan = Owned::start(WAIT);
            let mut server = Owned::start(WAIT);
            let request = server.request();
            let (orphan_pid, server_pid) = (orphan.0.id(), server.0.id());
            let result = terminate(&request, || Ok(vec![(orphan_pid, server_pid)])).unwrap();
            assert_eq!(result.stopped, request.roots);
            assert!(!server.running());
            assert!(orphan.running());
        }

        #[test]
        fn signals_nothing_when_a_tree_member_cannot_be_verified() {
            let mut server = Owned::start(WAIT);
            let request = server.request();
            let server_pid = server.0.id();
            // The System process refuses access also to an administrator.
            let error = terminate(&request, || Ok(vec![(4, server_pid)])).unwrap_err();
            assert!(error.contains("no process was signalled"), "{error}");
            assert!(server.running());
            assert!(terminate(&request, || Err("no table".into())).is_err());
            assert!(server.running());
        }

        #[test]
        fn refuses_this_process_and_malformed_identities() {
            for (pid, started_at) in [(std::process::id(), "1"), (5, "1';kill"), (0, "1")] {
                let roots = vec![WindowsProcessIdentity {
                    pid,
                    started_at: started_at.into(),
                }];
                let request = WindowsTreeTermination {
                    roots,
                    tree: true,
                    force: true,
                    grace_ms: 0,
                };
                assert!(terminate(&request, parents).is_err());
            }
        }
    }
}
