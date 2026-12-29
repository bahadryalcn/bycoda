//! Bounded SFTP CLI operations using the canonical SSH endpoint and trust policy.
//! No shell commands, private-key reads, remote configuration or overwrite bypass.
use crate::ssh_security::{connection_args, SshEndpoint};
use serde::Serialize;
use tauri::Manager;
#[path = "ssh_sftp_transfer.rs"]
mod transfer;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

struct OperationOwner {
    owner: String,
    alive: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
}
type Operations = Mutex<HashMap<String, OperationOwner>>;
static OPERATIONS: OnceLock<Operations> = OnceLock::new();
#[cfg(windows)]
type SftpJob = Arc<crate::owned_process_job::OwnedProcessJob>;
#[cfg(unix)]
type SftpJob = Arc<UnixProcessGroup>;
#[cfg(not(any(windows, unix)))]
type SftpJob = ();
struct OwnedSftpProcess {
    cancelled: Arc<AtomicBool>,
    #[cfg(unix)]
    group: Arc<UnixProcessGroup>,
    #[cfg(windows)]
    job: Arc<crate::owned_process_job::OwnedProcessJob>,
}
static PROCESS_IDS: OnceLock<Mutex<HashMap<String, OwnedSftpProcess>>> = OnceLock::new();
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;
#[cfg(unix)]
const TERM_GRACE: Duration = Duration::from_millis(300);
#[cfg(unix)]
const RETIRE_KILL_WAIT: Duration = Duration::from_millis(1500);
#[cfg(unix)]
const TEARDOWN_KILL_WAIT: Duration = Duration::from_millis(200);
const NORMAL_EXIT_PIPE_GRACE: Duration = Duration::from_millis(500);
const RETIRE_TIMEOUT: Duration = Duration::from_secs(5);

fn operations() -> &'static Operations {
    OPERATIONS.get_or_init(Default::default)
}

struct ProcessIdGuard(String);
impl Drop for ProcessIdGuard {
    fn drop(&mut self) {
        if let Some(processes) = PROCESS_IDS.get() {
            if let Ok(mut entries) = processes.lock() {
                entries.remove(&self.0);
            }
        }
    }
}

static RECOVERY_CLAIMS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

/// Holds one recovery id for a resume or discard; a second claim is refused.
struct RecoveryClaim(String);
impl RecoveryClaim {
    fn acquire(id: &str) -> Result<Self, String> {
        let mut busy = RECOVERY_CLAIMS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "Recovery registry unavailable")?;
        if !busy.insert(id.to_owned()) {
            return Err("Recovery already in progress".into());
        }
        Ok(Self(id.to_owned()))
    }
}
impl Drop for RecoveryClaim {
    fn drop(&mut self) {
        if let Ok(mut busy) = RECOVERY_CLAIMS.get_or_init(Default::default).lock() {
            busy.remove(&self.0);
        }
    }
}

/// A saved remote staging file that was never created has nothing to remove.
/// Only sftp's own answer for a missing path counts; ssh warnings such as an
/// absent identity file also say "No such file" while the staging file exists.
fn is_missing_remote(error: &str) -> bool {
    error
        .lines()
        .any(|line| line.contains("Can't ls:") && line.contains("not found"))
}

struct Operation {
    id: String,
    cancelled: Arc<AtomicBool>,
    owner: String,
    alive: Arc<AtomicBool>,
    endpoint: Option<SshEndpoint>,
    http_proxy_grant: Option<crate::ssh_http_proxy_credentials::HttpProxyGrant>,
    window_lease: Option<crate::ssh_window_lifecycle::Lease>,
}
impl Operation {
    #[cfg(test)]
    fn begin(id: String) -> Result<Self, String> {
        Self::begin_owned(
            id,
            "internal-test".into(),
            Arc::new(AtomicBool::new(true)),
            None,
        )
    }
    #[cfg(test)]
    fn begin_for_window(id: String, owner: &str, endpoint: &SshEndpoint) -> Result<Self, String> {
        Self::begin_for_window_with_lease(
            id,
            owner,
            endpoint,
            crate::ssh_window_lifecycle::capture(owner)?,
        )
    }
    fn begin_for_window_with_lease(
        id: String,
        owner: &str,
        endpoint: &SshEndpoint,
        lease: crate::ssh_window_lifecycle::Lease,
    ) -> Result<Self, String> {
        lease.check()?;
        if lease.owner() != owner {
            return Err("SFTP window owner changed".into());
        }
        let mut operation = Self::begin_owned(
            id,
            owner.into(),
            Arc::new(AtomicBool::new(true)),
            Some(endpoint.clone()),
        )?;
        operation.window_lease = Some(lease);
        operation.check()?;
        Ok(operation)
    }
    fn begin_owned(
        id: String,
        owner: String,
        alive: Arc<AtomicBool>,
        endpoint: Option<SshEndpoint>,
    ) -> Result<Self, String> {
        if SHUTTING_DOWN.load(Ordering::SeqCst) {
            return Err("SFTP is shutting down".into());
        }
        if !alive.load(Ordering::SeqCst) {
            return Err("SFTP owner window is closed".into());
        }
        if id.is_empty()
            || id.len() > 128
            || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err("Invalid SFTP operation identifier".into());
        }
        let mut entries = operations()
            .lock()
            .map_err(|_| "SFTP operation registry unavailable")?;
        if entries.contains_key(&id) {
            return Err("SFTP operation already running".into());
        }
        {
            let processes = PROCESS_IDS
                .get_or_init(Default::default)
                .lock()
                .map_err(|_| "SFTP process registry unavailable")?;
            if processes.contains_key(&id) {
                return Err("SFTP process retirement is still pending or unknown".into());
            }
            if entries.len() >= 8 || processes.len() >= 8 {
                return Err("Too many SFTP operations; wait for a transfer to finish".into());
            }
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        entries.insert(
            id.clone(),
            OperationOwner {
                owner: owner.clone(),
                alive: alive.clone(),
                cancelled: cancelled.clone(),
            },
        );
        Ok(Self {
            id,
            cancelled,
            owner,
            alive,
            endpoint,
            http_proxy_grant: None,
            window_lease: None,
        })
    }
    fn authorize_http_proxy(
        &mut self,
        app: &tauri::AppHandle,
        owner: &str,
        connection_id: &str,
        endpoint: &SshEndpoint,
        operation: &crate::ssh_http_proxy_credentials::ProxyOperation,
        ticket: Option<&str>,
    ) -> Result<(), String> {
        self.check()?;
        self.http_proxy_grant = ticket
            .map(|ticket| {
                app.state::<crate::ssh_http_proxy_credentials::HttpProxyCredentials>()
                    .consume(owner, ticket, Some(connection_id), endpoint, operation)
            })
            .transpose()?;
        Ok(())
    }
    fn check(&self) -> Result<(), String> {
        if let Some(lease) = &self.window_lease {
            lease.check()?;
        }
        if self.cancelled.load(Ordering::Relaxed) || !self.alive.load(Ordering::SeqCst) {
            Err("SFTP operation cancelled".into())
        } else {
            Ok(())
        }
    }
}
impl Drop for Operation {
    fn drop(&mut self) {
        if let Ok(mut entries) = operations().lock() {
            entries.remove(&self.id);
        }
    }
}

fn hidden(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
}

/// SFTP batch parser is not a shell, but wildcard expansion and control/newline
/// injection must still be prevented. Literal spaces, quotes and Unicode work.
fn quote_path(path: &str) -> Result<String, String> {
    if path.is_empty()
        || path.len() > 16384
        || path.chars().any(|c| c.is_control() || "*?[]{}".contains(c))
    {
        return Err("SFTP paths must be literal and contain no controls or wildcards".into());
    }
    let path = if path.starts_with('-') {
        format!("./{path}")
    } else {
        path.into()
    };
    Ok(format!(
        "\"{}\"",
        path.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

pub(crate) fn sftp_args(endpoint: &SshEndpoint) -> Result<Vec<String>, String> {
    let shared = connection_args(endpoint)?;
    let mut args = vec!["-q".into(), "-b".into(), "-".into()];
    let mut i = 0;
    while i < shared.len() {
        match shared[i].as_str() {
            "-p" => {
                args.extend(["-P".into(), shared[i + 1].clone()]);
                i += 2;
            }
            "-l" => {
                args.extend(["-o".into(), format!("User={}", shared[i + 1])]);
                i += 2;
            }
            _ => {
                args.push(shared[i].clone());
                i += 1;
            }
        }
    }
    args.extend([
        "-o".into(),
        "BatchMode=yes".into(),
        "--".into(),
        endpoint.host.clone(),
    ]);
    Ok(args)
}

fn transfer_args(endpoint: &SshEndpoint, progress: bool) -> Result<Vec<String>, String> {
    let mut args = sftp_args(endpoint)?;
    if progress {
        if args.first().is_some_and(|value| value == "-q") {
            args.remove(0);
        }
        args.insert(0, "-vvv".into());
    }
    Ok(args)
}

#[cfg(unix)]
struct UnixGroupState {
    owned: bool,
    leader_reaped: bool,
}

#[cfg(unix)]
struct UnixProcessGroup {
    pid: u32,
    state: Mutex<UnixGroupState>,
}

#[cfg(unix)]
fn leader_exited_unreaped(pid: u32) -> std::io::Result<bool> {
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::waitid(
            libc::P_PID,
            libc::id_t::from(pid),
            &mut info,
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
        )
    };
    if rc != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(info.si_signo != 0 || info.si_code != 0)
}

#[cfg(unix)]
impl UnixProcessGroup {
    fn new(pid: u32) -> Self {
        Self {
            pid,
            state: Mutex::new(UnixGroupState {
                owned: true,
                leader_reaped: false,
            }),
        }
    }

    /// Reaps the leader with `try_wait` while holding `self.state` so no concurrent
    /// close/signal can target the process group between reaping and marking `leader_reaped`.
    fn try_reap_leader(
        &self,
        child: &mut std::process::Child,
    ) -> std::io::Result<Option<std::process::ExitStatus>> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| std::io::Error::other("SFTP process group lock poisoned"))?;
        let status = child.try_wait()?;
        if status.is_some() {
            state.leader_reaped = true;
        }
        Ok(status)
    }

    /// Reaps an already-exited leader with `wait` while holding `self.state` so no
    /// concurrent close/signal can target the group after the leader is reaped.
    fn wait_and_reap_leader(
        &self,
        child: &mut std::process::Child,
    ) -> std::io::Result<std::process::ExitStatus> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| std::io::Error::other("SFTP process group lock poisoned"))?;
        let status = child.wait()?;
        state.leader_reaped = true;
        Ok(status)
    }

    fn release_ownership(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.owned = false;
        }
    }

    /// Signals the process group only while we still own it and the leader has not
    /// been reaped (an unreaped leader pins its PGID so the OS cannot reuse it).
    fn signal(&self, sig: libc::c_int) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        if !state.owned || state.leader_reaped || self.pid <= 1 {
            return false;
        }
        let ipid = self.pid as i32;
        unsafe {
            libc::kill(-ipid, sig);
            libc::kill(ipid, sig);
        }
        true
    }

    fn is_alive(&self) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        if !state.owned || self.pid <= 1 {
            return false;
        }
        unix_group_alive(self.pid as i32, state.leader_reaped)
    }

    fn terminate_bounded(
        &self,
        mut child: Option<std::process::Child>,
        term_grace: Duration,
        kill_wait: Duration,
    ) -> (Option<std::process::ExitStatus>, bool, bool) {
        // Never signal a group once the leader has been reaped; keep `child` unreaped
        // across TERM -> KILL so the leader's PID/PGID remains pinned until teardown ends.
        let mut status: Option<std::process::ExitStatus> = None;
        let has_unreaped_leader = child.is_some();
        let leader_gone = |child: &Option<std::process::Child>| -> bool {
            match child {
                None => true,
                Some(proc) => matches!(leader_exited_unreaped(proc.id()), Ok(true)),
            }
        };

        let mut group_clear_unreaped = false;
        if has_unreaped_leader {
            self.signal(libc::SIGTERM);
            let term_deadline = Instant::now() + term_grace;
            loop {
                if leader_gone(&child) && !unix_non_zombie_members_alive(self.pid as i32) {
                    group_clear_unreaped = true;
                    break;
                }
                if Instant::now() >= term_deadline {
                    break;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            if !group_clear_unreaped {
                self.signal(libc::SIGKILL);
                if let Some(proc) = child.as_mut() {
                    let _ = proc.kill();
                }
                let kill_deadline = Instant::now() + kill_wait;
                loop {
                    if leader_gone(&child) && !unix_non_zombie_members_alive(self.pid as i32) {
                        group_clear_unreaped = true;
                        break;
                    }
                    if Instant::now() >= kill_deadline {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(15));
                }
            }
        }

        // Reap the leader under `self.state` only after all destructive signals have been sent.
        let mut exited = child.is_none();
        if let Some(proc) = child.as_mut() {
            let reap_deadline = Instant::now() + Duration::from_millis(150);
            loop {
                if let Ok(Some(exit_status)) = self.try_reap_leader(proc) {
                    status = Some(exit_status);
                    exited = true;
                    break;
                }
                if Instant::now() >= reap_deadline {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        let settled = exited && (group_clear_unreaped || !self.is_alive());
        if exited && settled {
            self.release_ownership();
        }
        (status, exited, settled)
    }
}

/// Checks whether any non-zombie member of process group `pid` is still running.
/// On Linux `/proc` excludes zombie leaders directly; on other Unix platforms we
/// cannot distinguish a zombie leader from live descendants via `kill(-pid, 0)`
/// alone, so this conservatively returns `true` while the leader is unreaped.
#[cfg(unix)]
fn unix_non_zombie_members_alive(pid: i32) -> bool {
    #[cfg(target_os = "linux")]
    {
        if let Ok(entries) = fs::read_dir("/proc") {
            return entries.flatten().any(|entry| {
                let Some(member) = entry
                    .file_name()
                    .to_str()
                    .and_then(|name| name.parse::<i32>().ok())
                else {
                    return false;
                };
                let Ok(stat) = fs::read_to_string(entry.path().join("stat")) else {
                    return false;
                };
                let Some((_, rest)) = stat.rsplit_once(')') else {
                    return false;
                };
                let mut fields = rest.split_whitespace();
                let state = fields.next().unwrap_or("Z");
                let group = fields.nth(1).and_then(|field| field.parse::<i32>().ok());
                !matches!(state, "Z" | "X") && (group == Some(pid) || member == pid)
            });
        }
    }
    let _ = pid;
    true
}

#[cfg(unix)]
fn unix_group_alive(pid: i32, leader_reaped: bool) -> bool {
    #[cfg(target_os = "linux")]
    {
        if let Ok(entries) = fs::read_dir("/proc") {
            return entries.flatten().any(|entry| {
                let Some(member) = entry
                    .file_name()
                    .to_str()
                    .and_then(|name| name.parse::<i32>().ok())
                else {
                    return false;
                };
                let Ok(stat) = fs::read_to_string(entry.path().join("stat")) else {
                    return false;
                };
                let Some((_, rest)) = stat.rsplit_once(')') else {
                    return false;
                };
                let mut fields = rest.split_whitespace();
                let state = fields.next().unwrap_or("Z");
                let group = fields.nth(1).and_then(|field| field.parse::<i32>().ok());
                !matches!(state, "Z" | "X")
                    && (group == Some(pid) || (!leader_reaped && member == pid))
            });
        }
    }
    unsafe { libc::kill(-pid, 0) == 0 || (!leader_reaped && libc::kill(pid, 0) == 0) }
}

#[cfg(unix)]
fn stop_unix_groups(groups: &[Arc<UnixProcessGroup>], term_grace: Duration, kill_wait: Duration) {
    if groups.is_empty() {
        return;
    }
    for group in groups {
        group.signal(libc::SIGTERM);
    }
    let term_deadline = Instant::now() + term_grace;
    while Instant::now() < term_deadline {
        if groups.iter().all(|group| !group.is_alive()) {
            return;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    let remaining: Vec<&Arc<UnixProcessGroup>> =
        groups.iter().filter(|group| group.is_alive()).collect();
    if remaining.is_empty() {
        return;
    }
    for group in &remaining {
        group.signal(libc::SIGKILL);
    }
    let kill_deadline = Instant::now() + kill_wait;
    while Instant::now() < kill_deadline {
        if remaining.iter().all(|group| !group.is_alive()) {
            return;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

struct PipeTask<T> {
    rx: std::sync::mpsc::Receiver<T>,
    handle: Option<std::thread::JoinHandle<()>>,
    ready: Option<Result<T, ()>>,
}

impl<T: Send + 'static> PipeTask<T> {
    fn spawn(work: impl FnOnce() -> T + Send + 'static) -> Self {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let handle = std::thread::spawn(move || {
            let _ = tx.send(work());
        });
        Self {
            rx,
            handle: Some(handle),
            ready: None,
        }
    }

    fn poll_ready(&mut self) -> bool {
        if self.ready.is_some() {
            return true;
        }
        match self.rx.try_recv() {
            Ok(value) => {
                self.ready = Some(Ok(value));
                true
            }
            Err(std::sync::mpsc::TryRecvError::Empty) => false,
            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                self.ready = Some(Err(()));
                true
            }
        }
    }

    /// Finishes the pipe reader within `deadline`. If a detached descendant in another
    /// process group still holds the pipe open past `deadline`, returns `Err(())` without
    /// blocking indefinitely on `join()`.
    fn finish(mut self, deadline: Instant) -> Result<T, ()> {
        let value = match self.ready.take() {
            Some(result) => result?,
            None => self
                .rx
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| ())?,
        };
        if let Some(handle) = self.handle.take() {
            handle.join().map_err(|_| ())?;
        }
        Ok(value)
    }
}

struct PipeResults {
    #[cfg(unix)]
    status: Option<std::process::ExitStatus>,
    input: std::io::Result<()>,
    output: Vec<u8>,
    diagnostic: Vec<u8>,
}

// A timeout is not retirement proof: the reaper retains process and identity.
fn retire_process(
    child: Option<std::process::Child>,
    input: PipeTask<std::io::Result<()>>,
    output: PipeTask<Vec<u8>>,
    diagnostic: PipeTask<Vec<u8>>,
    guard: ProcessIdGuard,
    job: SftpJob,
) -> Option<PipeResults> {
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        #[cfg(windows)]
        let (exited, settled) = {
            job.terminate();
            let exited = match child {
                Some(mut child) => {
                    let _ = child.kill();
                    child.wait().is_ok()
                }
                None => true,
            };
            let settled = job.settle().is_ok();
            (exited, settled)
        };
        #[cfg(unix)]
        let (status, exited, settled) = job.terminate_bounded(child, TERM_GRACE, RETIRE_KILL_WAIT);
        #[cfg(not(any(windows, unix)))]
        let (exited, settled) = {
            let () = job;
            let exited = match child {
                Some(mut child) => {
                    let _ = child.kill();
                    child.wait().is_ok()
                }
                None => true,
            };
            (exited, exited)
        };
        if !(exited && settled) {
            std::mem::forget(guard);
            let _ = send.send(None);
            return;
        }
        // The process and its group/job are confirmed dead: release the registry
        // slot before draining pipes so detached pipe holders cannot exhaust capacity.
        drop(guard);
        let pipe_deadline = Instant::now() + NORMAL_EXIT_PIPE_GRACE;
        let results = match (
            input.finish(pipe_deadline),
            output.finish(pipe_deadline),
            diagnostic.finish(pipe_deadline),
        ) {
            (Ok(input), Ok(output), Ok(diagnostic)) => Some(PipeResults {
                #[cfg(unix)]
                status,
                input,
                output,
                diagnostic,
            }),
            _ => None,
        };
        let _ = send.send(results);
    });
    receive.recv_timeout(RETIRE_TIMEOUT).ok().flatten()
}

fn retire_cancelled(
    child: std::process::Child,
    input: PipeTask<std::io::Result<()>>,
    output: PipeTask<Vec<u8>>,
    diagnostic: PipeTask<Vec<u8>>,
    guard: ProcessIdGuard,
    job: SftpJob,
) -> bool {
    retire_process(Some(child), input, output, diagnostic, guard, job).is_some()
}

fn run_batch(
    endpoint: &SshEndpoint,
    batch: String,
    operation: &Operation,
) -> Result<String, String> {
    run_batch_progress(endpoint, batch, operation, None)
}

fn run_batch_progress(
    endpoint: &SshEndpoint,
    batch: String,
    operation: &Operation,
    progress: Option<Arc<transfer::Progress>>,
) -> Result<String, String> {
    operation.check()?;
    if operation
        .endpoint
        .as_ref()
        .is_some_and(|bound| bound != endpoint)
    {
        return Err("SFTP effective target changed during operation".into());
    }
    let mut command = Command::new(if cfg!(windows) { "sftp.exe" } else { "sftp" });
    hidden(&mut command);
    let http_proxy = crate::ssh_security::start_http_proxy_authorized(
        endpoint,
        operation.http_proxy_grant.as_ref(),
    )?;
    if let Some(proxy) = &http_proxy {
        command.envs(proxy.environment());
    }
    #[cfg(test)]
    if let Ok(path) = std::env::var("BYCODA_TEST_SFTP_KNOWN_HOSTS") {
        command.args(["-o", &format!("UserKnownHostsFile={path}")]);
    }
    command
        .args(transfer_args(endpoint, progress.is_some())?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("SSH_ASKPASS_REQUIRE", "never");
    run_spawned_command(command, batch, operation, progress)
}

fn run_spawned_command(
    mut command: Command,
    batch: String,
    operation: &Operation,
    progress: Option<Arc<transfer::Progress>>,
) -> Result<String, String> {
    let mut spawn = || {
        let mut processes = PROCESS_IDS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "SFTP process registry unavailable")?;
        if SHUTTING_DOWN.load(Ordering::SeqCst) {
            return Err("SFTP is shutting down".into());
        }
        operation.check()?;
        #[cfg(windows)]
        let job = Arc::new(
            crate::owned_process_job::OwnedProcessJob::new()
                .map_err(|_| "SFTP process ownership unavailable")?,
        );
        #[cfg(windows)]
        let child = job
            .spawn(&mut command)
            .map_err(|_| "OpenSSH SFTP is unavailable")?;
        #[cfg(not(windows))]
        let child = command.spawn().map_err(|_| "OpenSSH SFTP is unavailable")?;
        #[cfg(unix)]
        let job = Arc::new(UnixProcessGroup::new(child.id()));
        #[cfg(not(any(windows, unix)))]
        let job = ();
        processes.insert(
            operation.id.clone(),
            OwnedSftpProcess {
                cancelled: operation.cancelled.clone(),
                #[cfg(unix)]
                group: job.clone(),
                #[cfg(windows)]
                job: job.clone(),
            },
        );
        drop(processes);
        Ok::<_, String>((child, job))
    };
    let (mut child, job) = if let Some(lease) = &operation.window_lease {
        lease.with_live(spawn)?
    } else {
        spawn()?
    };
    let process_guard = ProcessIdGuard(operation.id.clone());
    let stdout = child.stdout.take().ok_or("SFTP output unavailable")?;
    let stderr = child.stderr.take().ok_or("SFTP diagnostics unavailable")?;
    let mut output = PipeTask::spawn(move || {
        let mut bytes = vec![];
        let _ = stdout.take(MAX_OUTPUT + 1).read_to_end(&mut bytes);
        bytes
    });
    let activity = progress.clone();
    let mut diagnostic = PipeTask::spawn(move || transfer::read_diagnostics(stderr, progress));
    let stdin = child.stdin.take().ok_or("SFTP input unavailable")?;
    // A long path can exceed an OS pipe buffer before authentication finishes.
    // Write on a separate thread so cancellation can still kill the transport.
    let mut input = PipeTask::spawn(move || {
        let mut stdin = stdin;
        stdin.write_all(batch.as_bytes())
    });
    // Transfers (the only callers with progress) get an idle window that live
    // data keeps extending plus a total ceiling; metadata keeps a flat limit.
    let mut deadline = transfer::Deadline::new(&operation.id, activity.is_some(), Instant::now());
    #[cfg(unix)]
    let (status, results) = {
        loop {
            let cancelled = operation.check().is_err();
            let expired = if cancelled {
                None
            } else {
                deadline.expired(
                    Instant::now(),
                    activity.as_ref().map_or(0, |progress| progress.activity()),
                )
            };
            if cancelled || expired.is_some() {
                let verified =
                    retire_cancelled(child, input, output, diagnostic, process_guard, job);
                return Err(match (verified, expired) {
                    (false, _) => "SFTP process retirement is unknown".into(),
                    (true, Some(expiry)) => expiry.message(),
                    (true, None) => "SFTP operation cancelled".into(),
                });
            }
            match leader_exited_unreaped(child.id()) {
                Ok(true) => break,
                Ok(false) => std::thread::sleep(Duration::from_millis(40)),
                Err(_) => {
                    let verified =
                        retire_cancelled(child, input, output, diagnostic, process_guard, job);
                    return Err(if verified {
                        "SFTP process failed"
                    } else {
                        "SFTP process retirement is unknown"
                    }
                    .into());
                }
            }
        }
        // Keep the leader unreaped while checking pipe drain and group exit so
        // its PGID stays pinned if retirement needs to signal surviving members.
        let drain_deadline = Instant::now() + NORMAL_EXIT_PIPE_GRACE;
        let mut settled_cleanly = false;
        loop {
            let input_ready = input.poll_ready();
            let output_ready = output.poll_ready();
            let diagnostic_ready = diagnostic.poll_ready();
            #[cfg(target_os = "linux")]
            let group_done = !unix_non_zombie_members_alive(child.id() as i32);
            #[cfg(not(target_os = "linux"))]
            let group_done = true;
            if input_ready && output_ready && diagnostic_ready && group_done {
                settled_cleanly = true;
                break;
            }
            if operation.check().is_err()
                || deadline
                    .expired(
                        Instant::now(),
                        activity.as_ref().map_or(0, |progress| progress.activity()),
                    )
                    .is_some()
                || Instant::now() >= drain_deadline
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        if settled_cleanly {
            let status = job
                .wait_and_reap_leader(&mut child)
                .map_err(|_| "SFTP process failed")?;
            if job.is_alive() {
                std::mem::forget(process_guard);
                return Err("SFTP process retirement is unknown".into());
            }
            job.release_ownership();
            drop(process_guard);
            let pipe_deadline = Instant::now() + NORMAL_EXIT_PIPE_GRACE;
            let bytes = output
                .finish(pipe_deadline)
                .map_err(|_| "SFTP output failed")?;
            let diagnostic = diagnostic
                .finish(pipe_deadline)
                .map_err(|_| "SFTP diagnostics failed")?;
            let input = input
                .finish(pipe_deadline)
                .map_err(|_| "SFTP input failed")?;
            (
                status,
                PipeResults {
                    status: Some(status),
                    input,
                    output: bytes,
                    diagnostic,
                },
            )
        } else {
            let Some(results) =
                retire_process(Some(child), input, output, diagnostic, process_guard, job)
            else {
                return Err("SFTP process retirement is unknown".into());
            };
            if operation.check().is_err() {
                return Err("SFTP operation cancelled".into());
            }
            if let Some(expiry) = deadline.expired(
                Instant::now(),
                activity.as_ref().map_or(0, |progress| progress.activity()),
            ) {
                return Err(expiry.message());
            }
            let status = results.status.ok_or("SFTP process retirement is unknown")?;
            (status, results)
        }
    };
    #[cfg(not(unix))]
    let (status, results) = {
        let status = loop {
            let cancelled = operation.check().is_err();
            let expired = if cancelled {
                None
            } else {
                deadline.expired(
                    Instant::now(),
                    activity.as_ref().map_or(0, |progress| progress.activity()),
                )
            };
            if cancelled || expired.is_some() {
                let verified =
                    retire_cancelled(child, input, output, diagnostic, process_guard, job);
                return Err(match (verified, expired) {
                    (false, _) => "SFTP process retirement is unknown".into(),
                    (true, Some(expiry)) => expiry.message(),
                    (true, None) => "SFTP operation cancelled".into(),
                });
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => std::thread::sleep(Duration::from_millis(40)),
                Err(_) => {
                    let verified =
                        retire_cancelled(child, input, output, diagnostic, process_guard, job);
                    return Err(if verified {
                        "SFTP process failed"
                    } else {
                        "SFTP process retirement is unknown"
                    }
                    .into());
                }
            }
        };
        let drain_deadline = Instant::now() + NORMAL_EXIT_PIPE_GRACE;
        let mut settled_cleanly = false;
        loop {
            let input_ready = input.poll_ready();
            let output_ready = output.poll_ready();
            let diagnostic_ready = diagnostic.poll_ready();
            if input_ready && output_ready && diagnostic_ready {
                settled_cleanly = true;
                break;
            }
            if operation.check().is_err()
                || deadline
                    .expired(
                        Instant::now(),
                        activity.as_ref().map_or(0, |progress| progress.activity()),
                    )
                    .is_some()
                || Instant::now() >= drain_deadline
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        let results = if settled_cleanly {
            drop(process_guard);
            let pipe_deadline = Instant::now() + NORMAL_EXIT_PIPE_GRACE;
            let bytes = output
                .finish(pipe_deadline)
                .map_err(|_| "SFTP output failed")?;
            let diagnostic = diagnostic
                .finish(pipe_deadline)
                .map_err(|_| "SFTP diagnostics failed")?;
            let input = input
                .finish(pipe_deadline)
                .map_err(|_| "SFTP input failed")?;
            PipeResults {
                input,
                output: bytes,
                diagnostic,
            }
        } else {
            let Some(results) = retire_process(None, input, output, diagnostic, process_guard, job)
            else {
                return Err("SFTP process retirement is unknown".into());
            };
            if operation.check().is_err() {
                return Err("SFTP operation cancelled".into());
            }
            if let Some(expiry) = deadline.expired(
                Instant::now(),
                activity.as_ref().map_or(0, |progress| progress.activity()),
            ) {
                return Err(expiry.message());
            }
            results
        };
        (status, results)
    };
    if results.input.is_err() {
        return Err("Could not send SFTP operation".into());
    }
    operation.check()?;
    let bytes = results.output;
    let diagnostic = results.diagnostic;
    if bytes.len() as u64 > MAX_OUTPUT || diagnostic.len() as u64 > MAX_OUTPUT {
        return Err("SFTP response exceeds 4 MiB; use a smaller directory".into());
    }
    if !status.success() {
        let message: String = String::from_utf8_lossy(&diagnostic)
            .chars()
            .filter(|c| !c.is_control() || *c == '\n')
            .take(1000)
            .collect();
        return Err(format!("SFTP failed: {}", message.trim()));
    }
    String::from_utf8(bytes).map_err(|_| "SFTP returned unsupported filename encoding".into())
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntry {
    pub name: String,
    pub kind: String,
}

fn parse_listing(content: &str) -> Result<Vec<SftpEntry>, String> {
    let mut entries = vec![];
    for line in content.lines() {
        let line = line.trim_start();
        let Some(kind) = line.chars().next().filter(|c| "-dl".contains(*c)) else {
            continue;
        };
        // OpenSSH's long listing has mode, links, owner, group, size, month,
        // day, time/year, then the untouched filename (which can contain spaces).
        if line.len() < 10
            || !line.as_bytes()[1..10]
                .iter()
                .all(|b| b"rwxstST-*".contains(b))
        {
            continue;
        }
        let mut rest = line;
        for _ in 0..8 {
            rest = rest.trim_start();
            let end = rest
                .find(char::is_whitespace)
                .ok_or("Unsupported SFTP directory listing")?;
            rest = &rest[end..];
        }
        let raw = rest.trim_start();
        let name = if kind == 'l' {
            raw.split_once(" -> ").map_or(raw, |(name, _)| name)
        } else {
            raw
        };
        if name == "." || name == ".." {
            continue;
        }
        if name.is_empty() || name.contains('/') {
            return Err("Unsupported SFTP filename".into());
        }
        // One unlistable control-character name must not hide its siblings.
        if name.chars().any(char::is_control) {
            continue;
        }
        entries.push(SftpEntry {
            name: name.into(),
            kind: match kind {
                'd' => "directory",
                'l' => "symlink",
                _ => "file",
            }
            .into(),
        });
    }
    entries.sort_by(|a, b| (a.kind != "directory", &a.name).cmp(&(b.kind != "directory", &b.name)));
    Ok(entries)
}

#[tauri::command]
pub async fn ssh_sftp_list(
    app: tauri::AppHandle,
    window: tauri::Window,
    connection_id: String,
    path: String,
    operation_id: String,
    http_proxy_ticket_id: Option<String>,
) -> Result<Vec<SftpEntry>, String> {
    crate::harness::run_blocking("ssh_sftp_list", move || {
        let owner_lease = crate::ssh_window_lifecycle::capture(window.label())?;
        let endpoint = crate::server_inventory::resolve_ssh_endpoint(&app, &connection_id)?;
        let request = crate::ssh_http_proxy_credentials::ProxyOperation::SftpList {
            operation_id: operation_id.clone(),
            path: path.clone(),
        };
        let mut operation = Operation::begin_for_window_with_lease(
            operation_id,
            window.label(),
            &endpoint,
            owner_lease,
        )?;
        operation.authorize_http_proxy(
            &app,
            window.label(),
            &connection_id,
            &endpoint,
            &request,
            http_proxy_ticket_id.as_deref(),
        )?;
        let output = run_batch(
            &endpoint,
            format!("ls -lan {}\nbye\n", quote_path(&path)?),
            &operation,
        )?;
        parse_listing(&output)
    })
    .await
}

fn publish_download(temporary: &Path, destination: &Path) -> Result<(), String> {
    publish_download_with(temporary, destination, |from, to| fs::hard_link(from, to))
}

/// Hard-links the staged file into place; a file system without hard links (exFAT, FAT,
/// some network shares) instead reserves the free name with an exclusive create and moves
/// the staged file over that reservation, so an existing file is still never replaced.
fn publish_download_with(
    temporary: &Path,
    destination: &Path,
    link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> Result<(), String> {
    const REFUSED: &str = "Could not publish download without overwriting; choose a new filename";
    let error = match link(temporary, destination) {
        Ok(()) => return Ok(()),
        Err(error) => error,
    };
    if error.kind() == std::io::ErrorKind::AlreadyExists {
        return Err(REFUSED.into());
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|_| REFUSED.to_string())?;
    // sftp wrote the staged bytes; flush them so a crash cannot leave an empty file in
    // place of the download. Windows only flushes a handle opened for writing.
    if let Err(error) = fs::OpenOptions::new()
        .write(true)
        .open(temporary)
        .and_then(|staged| staged.sync_all())
    {
        let _ = fs::remove_file(destination);
        return Err(format!("Could not save download: {error}"));
    }
    fs::rename(temporary, destination).map_err(|_| {
        let _ = fs::remove_file(destination);
        REFUSED.to_string()
    })
}

/// Downloads never overwrite an existing local path. Data stays in a sibling
/// temporary file until success; `publish_download` publishes it without
/// clobbering. A failed/cancelled transfer removes its own partial file.
#[tauri::command]
pub async fn ssh_sftp_download(
    app: tauri::AppHandle,
    window: tauri::Window,
    connection_id: String,
    remote_path: String,
    local_path: String,
    operation_id: String,
    http_proxy_ticket_id: Option<String>,
) -> Result<(), String> {
    crate::harness::run_blocking("ssh_sftp_download", move || {
        transfer::download(
            app,
            window,
            connection_id,
            remote_path,
            local_path,
            operation_id,
            http_proxy_ticket_id,
        )
    })
    .await
}

#[tauri::command]
pub async fn ssh_sftp_upload(
    app: tauri::AppHandle,
    window: tauri::Window,
    connection_id: String,
    local_path: String,
    remote_path: String,
    overwrite_confirmed: bool,
    operation_id: String,
    http_proxy_ticket_id: Option<String>,
) -> Result<u64, String> {
    crate::harness::run_blocking("ssh_sftp_upload", move || {
        transfer::upload(
            app,
            window,
            connection_id,
            local_path,
            remote_path,
            overwrite_confirmed,
            operation_id,
            http_proxy_ticket_id,
        )
    })
    .await
}

#[tauri::command(async)]
pub fn ssh_sftp_recoveries(
    app: tauri::AppHandle,
    window: tauri::Window,
    connection_id: String,
) -> Result<Vec<transfer::RecoveryView>, String> {
    transfer::list(&app, window.label(), &connection_id)
}

#[tauri::command]
pub async fn ssh_sftp_resume(
    app: tauri::AppHandle,
    window: tauri::Window,
    connection_id: String,
    recovery_id: String,
    overwrite_confirmed: bool,
    operation_id: String,
    http_proxy_ticket_id: Option<String>,
) -> Result<(), String> {
    crate::harness::run_blocking("ssh_sftp_resume", move || {
        transfer::resume(
            app,
            window,
            connection_id,
            recovery_id,
            overwrite_confirmed,
            operation_id,
            http_proxy_ticket_id,
        )
    })
    .await
}

#[tauri::command]
pub async fn ssh_sftp_discard(
    app: tauri::AppHandle,
    window: tauri::Window,
    connection_id: String,
    recovery_id: String,
    operation_id: String,
    http_proxy_ticket_id: Option<String>,
) -> Result<(), String> {
    crate::harness::run_blocking("ssh_sftp_discard", move || {
        transfer::discard(
            app,
            window,
            connection_id,
            recovery_id,
            operation_id,
            http_proxy_ticket_id,
        )
    })
    .await
}
/// App shutdown cancels all registered operations; each worker owns and reaps
/// its native child. Called before the application's final process teardown.
pub fn shutdown() {
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
    if let Ok(entries) = operations().lock() {
        for entry in entries.values() {
            entry.cancelled.store(true, Ordering::Relaxed);
        }
    }
    stop_owned_processes(None);
}

#[tauri::command]
pub fn ssh_sftp_cancel(window: tauri::Window, operation_id: String) -> Result<(), String> {
    cancel_for_window(window.label(), &operation_id)
}

fn cancel_for_window(owner: &str, operation_id: &str) -> Result<(), String> {
    if let Some(entry) = operations()
        .lock()
        .map_err(|_| "SFTP operation registry unavailable")?
        .get(operation_id)
    {
        if entry.owner != owner {
            return Err("SFTP operation belongs to another window".into());
        }
        entry.cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Closing one window cannot cancel or kill another window's transfers.
pub fn kill_window(owner: &str) {
    crate::ssh_window_lifecycle::close(owner);
    let ids = if let Ok(entries) = operations().lock() {
        entries
            .iter()
            .filter_map(|(id, entry)| {
                if entry.owner == owner {
                    entry.alive.store(false, Ordering::SeqCst);
                    entry.cancelled.store(true, Ordering::Relaxed);
                    Some((id.clone(), entry.cancelled.clone()))
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
    } else {
        vec![]
    };
    stop_owned_processes(Some(&ids));
}

fn stop_owned_processes(ids: Option<&[(String, Arc<AtomicBool>)]>) {
    #[cfg(windows)]
    {
        let targets: Vec<Arc<crate::owned_process_job::OwnedProcessJob>> = {
            let Ok(processes) = PROCESS_IDS.get_or_init(Default::default).lock() else {
                return;
            };
            processes
                .iter()
                .filter(|(id, process)| {
                    ids.is_none_or(|selected| {
                        selected.iter().any(|(candidate, token)| {
                            candidate == *id && Arc::ptr_eq(token, &process.cancelled)
                        })
                    })
                })
                .map(|(_, process)| process.job.clone())
                .collect()
        };
        for job in targets {
            job.terminate();
        }
    }
    #[cfg(unix)]
    {
        let targets: Vec<Arc<UnixProcessGroup>> = {
            let Ok(processes) = PROCESS_IDS.get_or_init(Default::default).lock() else {
                return;
            };
            processes
                .iter()
                .filter(|(id, process)| {
                    ids.is_none_or(|selected| {
                        selected.iter().any(|(candidate, token)| {
                            candidate == *id && Arc::ptr_eq(token, &process.cancelled)
                        })
                    })
                })
                .map(|(_, process)| process.group.clone())
                .collect()
        };
        stop_unix_groups(&targets, TERM_GRACE, TEARDOWN_KILL_WAIT);
    }
    #[cfg(not(any(windows, unix)))]
    let _ = ids;
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quotes_literal_paths_and_rejects_batch_injection() {
        assert_eq!(
            quote_path("/home/alice/a b\"c").unwrap(),
            "\"/home/alice/a b\\\"c\""
        );
        assert_eq!(quote_path("-option").unwrap(), "\"./-option\"");
        for path in ["", "x\nput bad", "x\rbye", "x\0", "/x/*", "/x/[a]"] {
            assert!(quote_path(path).is_err());
        }
    }
    #[test]
    fn maps_shared_policy_to_sftp_without_confusing_port_or_username() {
        let args = sftp_args(&SshEndpoint {
            host: "host.test".into(),
            user: Some("alice".into()),
            port: 2222,
            ..Default::default()
        })
        .unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-P", "2222"]));
        assert!(args.contains(&"User=alice".into()));
        assert!(args.contains(&"StrictHostKeyChecking=yes".into()));
        assert!(args.contains(&"BatchMode=yes".into()));
        assert!(!args.contains(&"-l".into()));
    }
    #[test]
    fn parses_spaces_and_symlinks_without_following_them() {
        let rows = parse_listing("sftp> ls -la .\ndrwxr-xr-x 2 alice staff 1 Oct 18 12:00 .\ndrwxr-xr-x 2 alice staff 1 Oct 18 12:00 folder name\n-rw-r--r-- 1 alice staff 3 Oct 18 2026 a b.txt\nlrwxrwxrwx 1 alice staff 4 Oct 18 12:00 link -> /secret\n").unwrap();
        assert_eq!(
            rows,
            vec![
                SftpEntry {
                    name: "folder name".into(),
                    kind: "directory".into()
                },
                SftpEntry {
                    name: "a b.txt".into(),
                    kind: "file".into()
                },
                SftpEntry {
                    name: "link".into(),
                    kind: "symlink".into()
                }
            ]
        );
    }
    #[test]
    fn numeric_listing_keeps_names_and_skips_control_character_entries() {
        let rows = parse_listing("sftp> ls -lan .\n-rw-r--r-- 1 1000 1000 3 Oct 18 2026 a b.txt\n-rw-r--r-- 1 1000 1000 3 Oct 18 2026 bad\u{7}name\n-rw-r--r-- 1 1000 1000 3 Oct 18 2026 ok.txt\n").unwrap();
        assert_eq!(
            rows,
            vec![
                SftpEntry {
                    name: "a b.txt".into(),
                    kind: "file".into()
                },
                SftpEntry {
                    name: "ok.txt".into(),
                    kind: "file".into()
                }
            ]
        );
    }
    #[test]
    fn cancellation_is_operation_scoped_and_cleans_registry() {
        let operation = Operation::begin("test-cancel-operation".into()).unwrap();
        assert!(Operation::begin("test-cancel-operation".into()).is_err());
        cancel_for_window("internal-test", "test-cancel-operation").unwrap();
        assert!(operation.check().is_err());
        drop(operation);
        assert!(Operation::begin("test-cancel-operation".into()).is_ok());
    }

    #[test]
    fn cancellation_requires_native_owner_window() {
        crate::ssh_window_lifecycle::register("sftp-owner").unwrap();
        let endpoint = SshEndpoint {
            host: "example.test".into(),
            port: 22,
            ..Default::default()
        };
        let operation =
            Operation::begin_for_window("owned-cancel".into(), "sftp-owner", &endpoint).unwrap();
        assert!(cancel_for_window("other-window", "owned-cancel").is_err());
        assert!(operation.check().is_ok());
        cancel_for_window("sftp-owner", "owned-cancel").unwrap();
        assert!(operation.check().is_err());
    }

    #[test]
    fn closing_window_stops_its_cleanup_but_not_another_owner_or_reopened_window() {
        crate::ssh_window_lifecycle::register("closing-sftp-owner").unwrap();
        crate::ssh_window_lifecycle::register("retained-sftp-owner").unwrap();
        let endpoint = SshEndpoint {
            host: "example.test".into(),
            port: 22,
            ..Default::default()
        };
        let first =
            Operation::begin_for_window("window-first".into(), "closing-sftp-owner", &endpoint)
                .unwrap();
        let other =
            Operation::begin_for_window("window-other".into(), "retained-sftp-owner", &endpoint)
                .unwrap();
        kill_window("closing-sftp-owner");
        assert!(first.check().is_err());
        assert!(other.check().is_ok());
        assert!(Operation::begin_owned(
            "cleanup-closed-owner".into(),
            first.owner.clone(),
            first.alive.clone(),
            first.endpoint.clone()
        )
        .is_err());
        assert!(
            Operation::begin_for_window("closed-late".into(), "closing-sftp-owner", &endpoint)
                .is_err()
        );
        let old_lease = first.window_lease.clone().unwrap();
        crate::ssh_window_lifecycle::register("closing-sftp-owner").unwrap();
        assert!(Operation::begin_for_window_with_lease(
            "old-generation".into(),
            "closing-sftp-owner",
            &endpoint,
            old_lease
        )
        .is_err());
        let reopened =
            Operation::begin_for_window("window-reopened".into(), "closing-sftp-owner", &endpoint)
                .unwrap();
        assert!(reopened.check().is_ok());
        assert!(!Arc::ptr_eq(&reopened.alive, &first.alive));
    }

    #[test]
    fn transfer_is_bound_to_effective_endpoint_before_process_spawn() {
        crate::ssh_window_lifecycle::register("target-window").unwrap();
        let endpoint = SshEndpoint {
            host: "original.test".into(),
            port: 22,
            ..Default::default()
        };
        let operation =
            Operation::begin_for_window("target-bound".into(), "target-window", &endpoint).unwrap();
        let changed = SshEndpoint {
            host: "different.test".into(),
            ..endpoint
        };
        assert_eq!(
            run_batch(&changed, "ls .\nbye\n".into(), &operation).unwrap_err(),
            "SFTP effective target changed during operation"
        );
        assert!(!PROCESS_IDS
            .get_or_init(Default::default)
            .lock()
            .unwrap()
            .contains_key("target-bound"));
    }

    #[test]
    fn download_publication_never_clobbers_an_existing_destination() {
        let root =
            std::env::temp_dir().join(format!("bycoda-sftp-publish-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let staged = root.join("staged");
        let destination = root.join("destination");
        fs::write(&staged, "new download").unwrap();
        fs::write(&destination, "owner contents").unwrap();
        assert!(publish_download(&staged, &destination).is_err());
        assert_eq!(fs::read_to_string(&destination).unwrap(), "owner contents");
        let fresh = root.join("new-name");
        publish_download(&staged, &fresh).unwrap();
        assert_eq!(fs::read_to_string(&fresh).unwrap(), "new download");
        for path in [staged, destination, fresh] {
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }

    // Regression for #1846: exFAT/FAT destinations refuse hard links, which left every
    // download there unpublishable after the whole transfer.
    #[test]
    fn download_publication_without_hard_links_moves_into_a_free_name_only() {
        let root =
            std::env::temp_dir().join(format!("bycoda-sftp-nolink-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let staged = root.join("staged");
        let destination = root.join("destination");
        fs::write(&staged, "new download").unwrap();
        fs::write(&destination, "owner contents").unwrap();
        let unsupported = |_: &Path, _: &Path| -> std::io::Result<()> {
            Err(std::io::Error::other("no hard links"))
        };
        assert!(publish_download_with(&staged, &destination, unsupported).is_err());
        assert_eq!(fs::read_to_string(&destination).unwrap(), "owner contents");
        let fresh = root.join("new-name");
        publish_download_with(&staged, &fresh, unsupported).unwrap();
        assert_eq!(fs::read_to_string(&fresh).unwrap(), "new download");
        assert!(!staged.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn cancelling_owned_job_does_not_kill_an_unrelated_process() {
        struct OtherChild(std::process::Child);
        impl Drop for OtherChild {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let mut unrelated = Command::new("cmd.exe");
        hidden(&mut unrelated);
        let mut unrelated = OtherChild(
            unrelated
                .args(["/D", "/C", "ping -n 30 127.0.0.1 >nul"])
                .spawn()
                .unwrap(),
        );
        let job = Arc::new(crate::owned_process_job::OwnedProcessJob::new().unwrap());
        let mut owned = Command::new("cmd.exe");
        owned.args(["/D", "/C", "ping -n 30 127.0.0.1 >nul"]);
        let child = job.spawn(&mut owned).unwrap();
        let id = format!("owned-sftp-job-{}", uuid::Uuid::new_v4());
        PROCESS_IDS
            .get_or_init(Default::default)
            .lock()
            .unwrap()
            .insert(
                id.clone(),
                OwnedSftpProcess {
                    cancelled: Arc::new(AtomicBool::new(false)),
                    job: job.clone(),
                },
            );
        assert!(Operation::begin(id.clone()).is_err());
        let guard = ProcessIdGuard(id.clone());
        let input = PipeTask::spawn(|| Ok(()));
        let output = PipeTask::spawn(Vec::new);
        let diagnostic = PipeTask::spawn(Vec::new);
        assert!(retire_cancelled(
            child, input, output, diagnostic, guard, job
        ));
        assert!(!PROCESS_IDS.get().unwrap().lock().unwrap().contains_key(&id));
        assert!(unrelated.0.try_wait().unwrap().is_none());
    }

    #[test]
    #[cfg(unix)]
    fn unix_group_cancel_and_close_retire_term_ignoring_descendant_holding_stderr() {
        struct UnrelatedGroup(std::process::Child);
        impl Drop for UnrelatedGroup {
            fn drop(&mut self) {
                unsafe {
                    libc::kill(-(self.0.id() as i32), libc::SIGKILL);
                }
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        fn spawn_unrelated() -> UnrelatedGroup {
            let mut cmd = Command::new("sh");
            hidden(&mut cmd);
            UnrelatedGroup(
                cmd.args(["-c", "sleep 30"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap(),
            )
        }
        fn build_term_ignoring_descendant(ready_path: &Path, exit_leader: bool) -> Command {
            let script = if exit_leader {
                "sh -c 'trap \"\" TERM; printf \"%s\\n\" \"$$\" > \"$1\"; while true; do sleep 1; done' sh \"$1\" >/dev/null & \
                 while [ ! -s \"$1\" ]; do sleep 0.01; done; printf 'ok'"
            } else {
                "sh -c 'trap \"\" TERM; printf \"%s\\n\" \"$$\" > \"$1\"; while true; do sleep 1; done' sh \"$1\" >/dev/null & \
                 while [ ! -s \"$1\" ]; do sleep 0.01; done; sleep 30"
            };
            let mut cmd = Command::new("sh");
            hidden(&mut cmd);
            cmd.args(["-c", script, "sh"])
                .arg(ready_path)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            cmd
        }
        fn wait_for_pid_file(path: &Path) -> i32 {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                if let Some(pid) = fs::read_to_string(path)
                    .ok()
                    .and_then(|content| content.trim().parse::<i32>().ok())
                {
                    return pid;
                }
                assert!(Instant::now() < deadline, "descendant did not become ready");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        let root = std::env::temp_dir().join(format!("bycoda-sftp-unix-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let mut unrelated = spawn_unrelated();

        // 1. Explicit cancellation kills TERM-ignoring descendant holding stderr and frees slot.
        let cancel_id = format!("unix-cancel-{}", uuid::Uuid::new_v4());
        let cancel_ready = root.join("cancel.pid");
        let cancel_cmd = build_term_ignoring_descendant(&cancel_ready, false);
        let cancel_id_worker = cancel_id.clone();
        let worker = std::thread::spawn(move || {
            let operation = Operation::begin(cancel_id_worker).unwrap();
            run_spawned_command(cancel_cmd, String::new(), &operation, None)
        });
        let cancel_desc_pid = wait_for_pid_file(&cancel_ready);
        let started = Instant::now();
        cancel_for_window("internal-test", &cancel_id).unwrap();
        assert_eq!(
            worker.join().unwrap().unwrap_err(),
            "SFTP operation cancelled"
        );
        assert!(started.elapsed() < Duration::from_secs(4));
        assert!(!PROCESS_IDS
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .contains_key(&cancel_id));
        assert!(Operation::begin(cancel_id.clone()).is_ok());
        assert!(!unix_group_alive(cancel_desc_pid, false));
        assert!(unrelated.0.try_wait().unwrap().is_none());

        // 2. Window close kills TERM-ignoring descendant holding stderr and frees slot.
        let owner = format!("unix-close-owner-{}", uuid::Uuid::new_v4());
        crate::ssh_window_lifecycle::register(&owner).unwrap();
        let close_id = format!("unix-close-{}", uuid::Uuid::new_v4());
        let close_ready = root.join("close.pid");
        let close_cmd = build_term_ignoring_descendant(&close_ready, false);
        let close_id_worker = close_id.clone();
        let owner_worker = owner.clone();
        let endpoint = SshEndpoint {
            host: "example.test".into(),
            port: 22,
            ..Default::default()
        };
        let worker = std::thread::spawn(move || {
            let operation =
                Operation::begin_for_window(close_id_worker, &owner_worker, &endpoint).unwrap();
            run_spawned_command(close_cmd, String::new(), &operation, None)
        });
        let close_desc_pid = wait_for_pid_file(&close_ready);
        let started = Instant::now();
        kill_window(&owner);
        assert_eq!(
            worker.join().unwrap().unwrap_err(),
            "SFTP operation cancelled"
        );
        assert!(started.elapsed() < Duration::from_secs(4));
        assert!(!PROCESS_IDS
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .contains_key(&close_id));
        assert!(Operation::begin(close_id.clone()).is_ok());
        assert!(!unix_group_alive(close_desc_pid, false));
        assert!(unrelated.0.try_wait().unwrap().is_none());

        // 3. Normal leader exit with a TERM-ignoring descendant holding stderr retires boundedly.
        let exit_id = format!("unix-leader-exit-{}", uuid::Uuid::new_v4());
        let exit_ready = root.join("leader-exit.pid");
        let exit_cmd = build_term_ignoring_descendant(&exit_ready, true);
        let started = Instant::now();
        let operation = Operation::begin(exit_id.clone()).unwrap();
        let output = run_spawned_command(exit_cmd, String::new(), &operation, None).unwrap();
        assert_eq!(output, "ok");
        assert!(started.elapsed() < Duration::from_secs(4));
        drop(operation);
        assert!(!PROCESS_IDS
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .contains_key(&exit_id));
        assert!(Operation::begin(exit_id).is_ok());
        let exit_desc_pid = wait_for_pid_file(&exit_ready);
        assert!(!unix_group_alive(exit_desc_pid, false));
        assert!(unrelated.0.try_wait().unwrap().is_none());

        // 4. Concurrent window-close signal racing with leader reaping cannot signal after reap.
        let mut quick_cmd = Command::new("sh");
        quick_cmd.args(["-c", "exit 0"]);
        hidden(&mut quick_cmd);
        let mut quick_child = quick_cmd.spawn().unwrap();
        let quick_group = Arc::new(UnixProcessGroup::new(quick_child.id()));
        let race_start = Arc::new(std::sync::Barrier::new(2));
        let reaped = Arc::new(AtomicBool::new(false));
        let race_done = Arc::new(AtomicBool::new(false));
        let sig_group = quick_group.clone();
        let sig_start = race_start.clone();
        let sig_reaped = reaped.clone();
        let sig_done = race_done.clone();
        let closer = std::thread::spawn(move || {
            sig_start.wait();
            while !sig_done.load(Ordering::Acquire) {
                let already_reaped = sig_reaped.load(Ordering::Acquire);
                let signaled = sig_group.signal(0);
                if already_reaped {
                    assert!(
                        !signaled,
                        "signal must never target group after leader reap"
                    );
                }
            }
        });
        race_start.wait();
        let _ = quick_group.wait_and_reap_leader(&mut quick_child).unwrap();
        reaped.store(true, Ordering::Release);
        assert!(!quick_group.signal(libc::SIGKILL));
        std::thread::yield_now();
        race_done.store(true, Ordering::Release);
        closer.join().unwrap();

        // 5. A child that switches process groups via libc::setsid() and holds stderr open
        // cannot hang finish() and does not leak its PROCESS_IDS capacity slot.
        let escaped_ready = root.join("escaped.pid");
        let mut escaped_cmd = Command::new(std::env::current_exe().unwrap());
        escaped_cmd
            .args([
                "--exact",
                "ssh_sftp::tests::unix_setsid_descendant_helper",
                "--nocapture",
            ])
            .env("BYCODA_TEST_SFTP_SETSID_PID", &escaped_ready);
        hidden(&mut escaped_cmd);
        escaped_cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let started = Instant::now();
        let escaped_id = format!("unix-escaped-{}", uuid::Uuid::new_v4());
        let operation = Operation::begin(escaped_id.clone()).unwrap();
        let result = run_spawned_command(escaped_cmd, String::new(), &operation, None);
        assert!(
            result.is_err(),
            "escaped child holding stderr must fail closed rather than hanging"
        );
        assert!(started.elapsed() < Duration::from_secs(4));
        assert!(!PROCESS_IDS
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .contains_key(&escaped_id));
        if let Ok(pid_text) = fs::read_to_string(&escaped_ready) {
            if let Ok(escaped_pid) = pid_text.trim().parse::<i32>() {
                unsafe {
                    libc::kill(-escaped_pid, libc::SIGKILL);
                    libc::kill(escaped_pid, libc::SIGKILL);
                }
            }
        }

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    #[cfg(unix)]
    // The child must outlive this helper; the parent test kills it by its written PID.
    #[allow(clippy::zombie_processes)]
    fn unix_setsid_descendant_helper() {
        let Ok(pid_path) = std::env::var("BYCODA_TEST_SFTP_SETSID_PID") else {
            return;
        };
        use std::os::unix::process::CommandExt;
        let mut grandchild = Command::new("sleep");
        grandchild
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());
        unsafe {
            grandchild.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let child = grandchild.spawn().unwrap();
        fs::write(pid_path, format!("{}\n", child.id())).unwrap();
        print!("ok");
    }

    #[test]
    fn pipe_task_finish_returns_bounded_error_when_descendant_holds_pipe_open() {
        let (hold_tx, hold_rx) = std::sync::mpsc::channel::<()>();
        let task = PipeTask::spawn(move || {
            let _ = hold_rx.recv();
            vec![1u8]
        });
        let started = Instant::now();
        assert!(task
            .finish(Instant::now() + Duration::from_millis(80))
            .is_err());
        assert!(started.elapsed() < Duration::from_secs(1));
        drop(hold_tx);
    }

    #[test]
    fn pipe_timeout_for_dead_process_releases_slot_across_more_than_capacity_runs() {
        let mut holders = Vec::new();
        for i in 0..10 {
            let id = format!("pipe-timeout-capacity-{i}-{}", uuid::Uuid::new_v4());
            let operation = Operation::begin(id.clone())
                .unwrap_or_else(|e| panic!("iteration {i} exhausted SFTP capacity: {e}"));
            #[cfg(windows)]
            let job = Arc::new(crate::owned_process_job::OwnedProcessJob::new().unwrap());
            #[cfg(unix)]
            let job = {
                let g = Arc::new(UnixProcessGroup::new(999_999));
                g.release_ownership();
                g
            };
            #[cfg(not(any(windows, unix)))]
            let job = ();
            PROCESS_IDS
                .get_or_init(Default::default)
                .lock()
                .unwrap()
                .insert(
                    id.clone(),
                    OwnedSftpProcess {
                        cancelled: operation.cancelled.clone(),
                        #[cfg(unix)]
                        group: job.clone(),
                        #[cfg(windows)]
                        job: job.clone(),
                    },
                );
            let guard = ProcessIdGuard(id.clone());
            let input = PipeTask::spawn(|| Ok(()));
            let output = PipeTask::spawn(Vec::new);
            let (hold_tx, hold_rx) = std::sync::mpsc::channel::<()>();
            holders.push(hold_tx);
            let diagnostic = PipeTask::spawn(move || {
                let _ = hold_rx.recv();
                Vec::new()
            });
            assert!(retire_process(None, input, output, diagnostic, guard, job).is_none());
            assert!(
                !PROCESS_IDS.get().unwrap().lock().unwrap().contains_key(&id),
                "dead process slot must be released even after pipe timeout (iteration {i})"
            );
            drop(operation);
        }
        drop(holders);
    }

    #[test]
    #[cfg(windows)]
    fn real_sftp_cancellation_reaps_transport_while_peer_stalls() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let worker = std::thread::spawn(move || {
            let operation = Operation::begin("real-cancel-stalled-sftp".into()).unwrap();
            run_batch(
                &SshEndpoint {
                    host: "127.0.0.1".into(),
                    port,
                    ..Default::default()
                },
                "ls .\nbye\n".into(),
                &operation,
            )
        });
        let deadline = Instant::now() + Duration::from_secs(10);
        let peer = loop {
            if let Ok((peer, _)) = listener.accept() {
                break peer;
            }
            assert!(
                Instant::now() < deadline,
                "sftp must reach disposable protocol peer"
            );
            std::thread::sleep(Duration::from_millis(10));
        };
        let started = Instant::now();
        cancel_for_window("internal-test", "real-cancel-stalled-sftp").unwrap();
        let result = worker.join().unwrap();
        assert_eq!(result.unwrap_err(), "SFTP operation cancelled");
        assert!(started.elapsed() < Duration::from_secs(8));
        assert!(!PROCESS_IDS
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .contains_key("real-cancel-stalled-sftp"));
        drop(peer);
    }

    #[test]
    #[ignore = "Requires BYCODA_TEST_SFTP_ROOT and disposable running sshd"]
    fn real_sftp_lists_puts_renames_downloads_and_reports_missing_paths() {
        let root = std::env::var("BYCODA_TEST_SFTP_ROOT").expect("fixture root");
        let key = std::env::var("BYCODA_TEST_SFTP_IDENTITY").expect("fixture identity reference");
        let port = fs::read_to_string(Path::new(&root).join("port.txt"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let endpoint = SshEndpoint {
            host: "127.0.0.1".into(),
            user: Some(std::env::var("USERNAME").unwrap()),
            port,
            identity_file: Some(key),
            jump_host: None,
            ..Default::default()
        };
        let operation = Operation::begin("real-sftp-fixture".into()).unwrap();
        let source = Path::new(&root).join("source file.txt");
        let staging = Path::new(&root).join("uploaded.partial");
        let published = Path::new(&root).join("uploaded file.txt");
        let download = Path::new(&root).join("downloaded file.txt");
        fs::write(&source, "fixture transfer Türkçe 日本語\n").unwrap();
        let path = |path: &Path| quote_path(&path.to_string_lossy().replace('\\', "/")).unwrap();
        let batch = format!(
            "put {} {}\nrename {} {}\nget {} {}\nls -la {}\nbye\n",
            path(&source),
            path(&staging),
            path(&staging),
            path(&published),
            path(&published),
            path(&download),
            path(Path::new(&root))
        );
        let output = run_batch(&endpoint, batch, &operation).unwrap();
        assert_eq!(fs::read(&source).unwrap(), fs::read(&download).unwrap());
        assert_eq!(fs::read(&source).unwrap(), fs::read(&published).unwrap());
        assert!(parse_listing(&output)
            .unwrap()
            .iter()
            .any(|entry| entry.name == "uploaded file.txt"));
        assert!(run_batch(
            &endpoint,
            "ls /bycoda-nonexistent-fixture-path\nbye\n".into(),
            &operation
        )
        .is_err());
    }
}
