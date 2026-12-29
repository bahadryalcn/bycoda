//! Owner-approved one-off commands on saved SSH targets. Manual terminals stay private.
//! Receipts are memory-only and never replayed after restart. No trust or credential import.
use crate::{
    remote::{NativeServiceChannel, NativeServiceReply},
    ssh_group_defaults::RemoteShellKind,
    ssh_remote_shell::{PowerShellProgram, RemoteFlavor},
    ssh_security::SshEndpoint,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    process::{Command, Stdio},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const OUTPUT_LIMIT: usize = 256 * 1024;
const MAX_JOBS: usize = 64;
const MAX_ACTIVE: usize = 8;
// Longer than the maximum command and transport deadlines; never evict active jobs.
const SETTLED_TTL: Duration = Duration::from_secs(10 * 60);
static SPAWN_GATE: Mutex<()> = Mutex::new(());
static STOPPED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub(super) fn shutdown() {
    // Spawn and shutdown share this lock; no child can start after retirement.
    let _gate = SPAWN_GATE.lock().unwrap_or_else(|e| e.into_inner());
    STOPPED.store(true, std::sync::atomic::Ordering::Release);
}
/// Child has one owner even if thread creation or supervision unwinds.
struct OwnedChild(std::process::Child);
impl std::ops::Deref for OwnedChild {
    type Target = std::process::Child;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl std::ops::DerefMut for OwnedChild {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}
impl Drop for OwnedChild {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            crate::harness::terminate_all(&[self.0.id()]);
            let _ = self.0.kill();
            let _ = self.0.try_wait();
        }
    }
}
#[derive(Clone, Hash, PartialEq, Eq)]
struct Key {
    environment: String,
    source: SshSource,
    request: String,
}
#[derive(Clone, Hash, PartialEq, Eq)]
enum SshSource {
    Session { project: String, session: String },
    AssistantThread { thread: String },
}
struct Job {
    issuer: Arc<NativeServiceChannel>,
    activity_owner: Option<Arc<crate::control::receipts::WindowIssuer>>,
    created_at: Instant,
    created_at_epoch_ms: u128,
    server: String,
    signature: String,
    endpoint_digest: String,
    state: &'static str,
    exit_code: Option<i32>,
    reason: Option<&'static str>,
    remote_unknown: bool,
    cancel: bool,
    output: Vec<u8>,
    stderr: Vec<bool>,
    pending_stdout: Vec<u8>,
    pending_stderr: Vec<u8>,
    output_full: bool,
    total: u64,
    settled_at: Option<Instant>,
    /// Who admitted the command: `owner`, `sessionFullAccess` or `standingConsent`.
    approved_by: Option<&'static str>,
}
impl Job {
    fn activity(&self, request: &str) -> Option<Value> {
        // The exact command is already retained in the replay signature. Never include endpoint data.
        let (_, command, _): (String, String, u64) = serde_json::from_str(&self.signature).ok()?;
        let mut start = self.output.len().saturating_sub(24 * 1024);
        while self
            .output
            .get(start)
            .is_some_and(|byte| byte & 0xc0 == 0x80)
        {
            start += 1;
        }
        Some(json!({
            "requestId": request, "command": command, "state": self.state,
            "startedAt": self.created_at_epoch_ms,
            "output": String::from_utf8_lossy(&self.output[start..]),
            "exitCode": self.exit_code, "remoteOutcomeUnknown": self.remote_unknown,
            "truncated": start > 0 || self.output_full,
        }))
    }
    fn activity_owned_by(
        &self,
        server: &str,
        owner: &Arc<crate::control::receipts::WindowIssuer>,
    ) -> bool {
        self.server == server
            && self.issuer.is_current()
            && owner.is_live()
            && self
                .activity_owner
                .as_ref()
                .is_some_and(|bound| Arc::ptr_eq(bound, owner))
    }
    fn authorize_issuer(&self, issuer: &Arc<NativeServiceChannel>) -> Result<(), String> {
        if !Arc::ptr_eq(&self.issuer, issuer) || !self.issuer.is_current() {
            return Err("SSH execution belongs to a retired or different native issuer".into());
        }
        Ok(())
    }
    fn replay(
        &self,
        issuer: &Arc<NativeServiceChannel>,
        signature: &str,
        digest: &str,
    ) -> Result<(), String> {
        self.authorize_issuer(issuer)?;
        if self.signature != signature || self.endpoint_digest != digest {
            return Err(
                "SSH requestId already used with different command or target configuration".into(),
            );
        }
        Ok(())
    }
    fn append(&mut self, bytes: &[u8], stderr: bool) {
        self.total = self.total.saturating_add(bytes.len() as u64);
        let pending = if stderr {
            &mut self.pending_stderr
        } else {
            &mut self.pending_stdout
        };
        pending.extend_from_slice(bytes);
        let mut remaining_bytes = pending.as_slice();
        let complete = loop {
            match std::str::from_utf8(remaining_bytes) {
                Ok(_) => break pending.len(),
                Err(error) => match error.error_len() {
                    Some(len) => remaining_bytes = &remaining_bytes[error.valid_up_to() + len..],
                    None => break pending.len() - remaining_bytes.len() + error.valid_up_to(),
                },
            }
        };
        let ready: Vec<u8> = pending.drain(..complete).collect();
        self.retain_output(&ready, stderr);
    }
    fn retain_output(&mut self, bytes: &[u8], stderr: bool) {
        if self.output_full {
            return;
        }
        let remaining = OUTPUT_LIMIT.saturating_sub(self.output.len());
        let mut take = bytes.len().min(remaining);
        if take < bytes.len() {
            self.output_full = true;
            while take > 0 && !complete_utf8_prefix(&bytes[..take]) {
                take -= 1;
            }
        }
        self.output.extend_from_slice(&bytes[..take]);
        self.stderr.extend(std::iter::repeat_n(stderr, take));
    }
    fn flush_pending(&mut self) {
        let stdout = std::mem::take(&mut self.pending_stdout);
        let stderr = std::mem::take(&mut self.pending_stderr);
        self.retain_output(&stdout, false);
        self.retain_output(&stderr, true);
    }
    fn active(&self) -> bool {
        matches!(self.state, "pendingApproval" | "running")
    }
    fn result(&self, request: &str, offset: u64, max_bytes: usize) -> Value {
        let start = usize::try_from(offset)
            .unwrap_or(usize::MAX)
            .min(self.output.len());
        let target = start.saturating_add(max_bytes).min(self.output.len());
        // Keep each stream's UTF-8 sequences intact even when reads from stdout
        // and stderr interleave. Incomplete live output waits for the next read.
        let boundary = |end: usize| {
            if end == self.output.len() && !self.active() {
                // A process may end with genuinely malformed or truncated bytes.
                return true;
            }
            let mut streams = [Vec::new(), Vec::new(), Vec::new()];
            for i in start..end {
                streams[0].push(self.output[i]);
                streams[if self.stderr[i] { 2 } else { 1 }].push(self.output[i]);
            }
            streams.iter().all(|bytes| complete_utf8_prefix(bytes))
        };
        let end = (target..=target.saturating_add(12).min(self.output.len()))
            .find(|end| boundary(*end))
            .or_else(|| (start..target).rev().find(|end| boundary(*end)))
            .unwrap_or(start);
        let stdout: Vec<u8> = (start..end)
            .filter(|i| !self.stderr[*i])
            .map(|i| self.output[i])
            .collect();
        let stderr: Vec<u8> = (start..end)
            .filter(|i| self.stderr[*i])
            .map(|i| self.output[i])
            .collect();
        json!({"requestId":request,"serverId":self.server,"state":self.state,"exitCode":self.exit_code,
            "reason":self.reason,"approvedBy":self.approved_by,"remoteOutcomeUnknown":self.remote_unknown,"cancelRequested":self.cancel,
            "output":String::from_utf8_lossy(&self.output[start..end]),"cursor":end,"nextOffset":end,
            "stdout":String::from_utf8_lossy(&stdout),"stderr":String::from_utf8_lossy(&stderr),
            "hasMore":end<self.output.len(),"truncated":self.total>self.output.len() as u64,
            "totalBytes":self.total,"retainedBytes":self.output.len()})
    }
}

fn epoch_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}
fn complete_utf8_prefix(mut bytes: &[u8]) -> bool {
    while !bytes.is_empty() {
        match std::str::from_utf8(bytes) {
            Ok(_) => return true,
            Err(error) => match error.error_len() {
                Some(len) => bytes = &bytes[error.valid_up_to() + len..],
                None => return false,
            },
        }
    }
    true
}
#[derive(Default)]
struct Jobs {
    entries: HashMap<Key, Arc<Mutex<Job>>>,
    cancellation_capacity_exhausted: bool,
}
impl Jobs {
    #[cfg(test)]
    fn new() -> Self {
        Self::default()
    }
}
impl std::ops::Deref for Jobs {
    type Target = HashMap<Key, Arc<Mutex<Job>>>;
    fn deref(&self) -> &Self::Target {
        &self.entries
    }
}
impl std::ops::DerefMut for Jobs {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.entries
    }
}
type ConversationKey = (String, SshSource);
/// Native dialogs cannot be dismissed programmatically, so a slot is held until the
/// dialog reports back, even after its request has already hit deadline or cancel.
struct ApprovalSlot(ConversationKey);
fn approval_slots() -> &'static Mutex<HashSet<ConversationKey>> {
    static SLOTS: OnceLock<Mutex<HashSet<ConversationKey>>> = OnceLock::new();
    SLOTS.get_or_init(Mutex::default)
}
impl ApprovalSlot {
    fn try_take(conversation: &ConversationKey) -> Option<Self> {
        let mut open = approval_slots().lock().unwrap_or_else(|e| e.into_inner());
        open.insert(conversation.clone())
            .then(|| Self(conversation.clone()))
    }
}
impl Drop for ApprovalSlot {
    fn drop(&mut self) {
        approval_slots()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
    }
}
fn evict_expired(jobs: &mut Jobs, now: Instant) {
    jobs.retain(|_, job| {
        // A poisoned job has unknown state and must not be evicted.
        job.lock()
            .map(|job| {
                job.active()
                    || job.remote_unknown
                    || job.settled_at.is_none_or(|settled| {
                        now.checked_duration_since(settled).unwrap_or_default() < SETTLED_TTL
                    })
            })
            .unwrap_or(true)
    });
}
fn jobs() -> &'static Mutex<Jobs> {
    static JOBS: OnceLock<Mutex<Jobs>> = OnceLock::new();
    JOBS.get_or_init(Mutex::default)
}
fn cancel_or_reserve(
    jobs: &mut Jobs,
    key: &Key,
    issuer: &Arc<NativeServiceChannel>,
) -> Result<Arc<Mutex<Job>>, String> {
    if let Some(job) = jobs.get(key) {
        let mut value = job.lock().map_err(|_| "SSH execution unavailable")?;
        value.authorize_issuer(issuer)?;
        if value.active() {
            value.cancel = true;
        }
        return Ok(job.clone());
    }
    evict_expired(jobs, Instant::now());
    if jobs.len() >= MAX_JOBS {
        // Never let a later receipt expiry admit an execute whose earlier Stop could not be recorded.
        jobs.cancellation_capacity_exhausted = true;
        return Err("SSH cancellation receipts are full; new execution remains fenced".into());
    }
    // A delayed original execute must not escape Stop after cancellation arrived first.
    // Keep this tombstone for the exact issuer lifetime; no process was entered.
    let job = Arc::new(Mutex::new(Job {
        issuer: issuer.clone(),
        activity_owner: None,
        created_at: Instant::now(),
        created_at_epoch_ms: epoch_ms(),
        server: String::new(),
        signature: String::new(),
        endpoint_digest: String::new(),
        state: "cancelled",
        exit_code: None,
        reason: Some("cancelled_before_start"),
        remote_unknown: false,
        cancel: true,
        output: vec![],
        stderr: vec![],
        pending_stdout: vec![],
        pending_stderr: vec![],
        output_full: false,
        total: 0,
        settled_at: None,
        approved_by: None,
    }));
    jobs.insert(key.clone(), job.clone());
    Ok(job)
}
fn text(value: &Value, field: &str, limit: usize) -> Result<String, String> {
    value[field]
        .as_str()
        .filter(|v| !v.is_empty() && v.chars().count() <= limit && !v.contains('\0'))
        .map(str::to_owned)
        .ok_or_else(|| format!("Invalid SSH {field}"))
}
fn request_id(value: &Value) -> Result<String, String> {
    let id = text(value, "requestId", 100)?;
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Invalid SSH requestId".into());
    }
    Ok(id)
}
fn exact(input: &Value, allowed: &[&str]) -> Result<(), String> {
    if input
        .as_object()
        .is_none_or(|v| v.keys().any(|key| !allowed.contains(&key.as_str())))
    {
        return Err("Unsupported SSH execution field".into());
    }
    Ok(())
}
fn number(input: &Value, key: &str, default: u64, min: u64, max: u64) -> Result<u64, String> {
    match input.get(key) {
        None => Ok(default),
        Some(v) => v
            .as_u64()
            .filter(|n| (min..=max).contains(n))
            .ok_or_else(|| format!("Invalid SSH {key}")),
    }
}
fn key(request: &Value) -> Result<Key, String> {
    let source = match (request.get("sessionId"), request.get("threadId")) {
        (Some(_), None) => SshSource::Session {
            project: text(request, "cwd", 32768)?,
            session: text(request, "sessionId", 300)?,
        },
        (None, Some(_)) if request.get("cwd").is_none() && request.get("projectId").is_none() => {
            SshSource::AssistantThread {
                thread: text(request, "threadId", 300)?,
            }
        }
        _ => return Err("Exactly one SSH source is required".into()),
    };
    Ok(Key {
        environment: text(request, "environmentId", 300)?,
        source,
        request: request_id(&request["input"])?,
    })
}
fn digest(endpoint: &SshEndpoint) -> Result<String, String> {
    let endpoint = serde_json::to_value(endpoint).map_err(|_| "Invalid SSH endpoint")?;
    // Runtime configuration is skipped by SshEndpoint serialization; include it explicitly.
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&endpoint).map_err(|_| "Invalid SSH endpoint")?)
    ))
}
fn endpoint_digest(endpoint: &SshEndpoint) -> Result<String, String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&json!([
                digest(endpoint)?,
                endpoint.runtime_configuration.as_ref().map(|c| &c.digest)
            ]))
            .map_err(|_| "Invalid SSH configuration")?
        )
    ))
}
fn check(
    request: &Value,
    issuer: &Arc<NativeServiceChannel>,
    taken: &NativeServiceReply,
) -> Result<(), String> {
    taken.check()?;
    if !taken.is_issued_by(issuer)
        || !issuer.is_current()
        || request["environmentId"].as_str() != Some(issuer.environment_id())
    {
        return Err("SSH execution issuer changed".into());
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "Clock unavailable")?
        .as_millis() as u64;
    if request["deadline"]
        .as_u64()
        .is_none_or(|deadline| deadline <= now)
    {
        return Err("SSH execution request expired".into());
    }
    Ok(())
}
fn authorize(
    request: &Value,
    issuer: &Arc<NativeServiceChannel>,
    taken: &NativeServiceReply,
    bypassed_approval: bool,
) -> Result<bool, String> {
    check(request, issuer, taken)?;
    if STOPPED.load(std::sync::atomic::Ordering::Acquire) {
        return Err("SSH execution service is shutting down".into());
    }
    let ssh_execute = request["action"] == "servers.ssh.execute";
    issuer.project(
        "conversation.desktop.authorize",
        json!({"id":request["id"],"action":request["action"]}),
        |value| ssh_authorization(value, false),
    )?;
    let full_access = if ssh_execute {
        issuer.project(
            "conversation.desktop.authorize",
            json!({"id":request["id"],"action":"servers.ssh.execute.permission"}),
            |value| ssh_permission(value, bypassed_approval),
        )?
    } else {
        false
    };
    check(request, issuer, taken)?;
    Ok(full_access)
}
fn ssh_permission(value: &Value, bypassed_approval: bool) -> Result<bool, String> {
    // Older Hosts reject the private action; ordinary authority was checked first.
    if value == &json!({"authorized":false}) {
        return ssh_authorization(&json!({"authorized":true}), bypassed_approval);
    }
    ssh_authorization(value, bypassed_approval)
}
fn ssh_authorization(value: &Value, bypassed_approval: bool) -> Result<bool, String> {
    let object = value.as_object().ok_or("Invalid SSH authorization")?;
    if object.get("authorized") != Some(&Value::Bool(true)) {
        return Err("Original SSH operation authority was revoked".into());
    }
    let full_access = match (object.len(), object.get("fullAccess")) {
        (1, None) => false, // Older Hosts still require native approval.
        (2, Some(Value::Bool(full_access))) => *full_access,
        _ => return Err("Invalid SSH authorization".into()),
    };
    if bypassed_approval && !full_access {
        return Err("SSH full-access permission was revoked before execution".into());
    }
    Ok(full_access)
}
fn literal(value: &str) -> String {
    // Show exact text without newline, bidi, or control characters changing dialog layout.
    let mut out = String::from("\"");
    for c in value.chars() {
        if c.is_control()
            || matches!(c,'\u{061c}'|'\u{200e}'|'\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        {
            out.push_str(&format!("\\u{{{:x}}}", c as u32));
        } else {
            match c {
                '"' => out.push_str("\\\""),
                '\\' => out.push_str("\\\\"),
                _ => out.push(c),
            }
        }
    }
    out.push('"');
    out
}
fn prepare(
    endpoint: &SshEndpoint,
    script: &str,
    flavor: RemoteFlavor,
) -> Result<(Command, Vec<u8>), String> {
    let shell = flavor.kind();
    let mut args = crate::ssh_security::connection_args(endpoint)?;
    args.extend([
        "-o".into(),
        "BatchMode=yes".into(),
        "-T".into(),
        "--".into(),
        endpoint.host.clone(),
        flavor.stdin_command(),
    ]);
    let mut input = endpoint
        .runtime_configuration
        .as_ref()
        .map(|c| crate::ssh_environment::prologue(&c.environment, shell))
        .transpose()?
        .unwrap_or_default();
    input.push_str(script);
    input.push('\n');
    let mut command = Command::new("ssh");
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("PATH", crate::harness::gui_search_path());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    crate::hide_window_console(&mut command);
    Ok((command, input.into_bytes()))
}
#[cfg(unix)]
fn nonblocking<T: std::os::fd::AsRawFd>(pipe: &T) -> bool {
    let fd = pipe.as_raw_fd();
    // SAFETY: fd belongs to the live pipe, and fcntl does not take ownership.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        flags >= 0 && libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) == 0
    }
}
#[cfg(windows)]
fn nonblocking<T>(_pipe: &T) -> bool {
    true
}

/// Waits for a pipe to become ready, bounded so stop and deadline checks still run.
/// Unix polls the fd, so data or EOF wakes the thread at once. Elsewhere pipes block in
/// the kernel and this only paces a retry.
trait PipeReady {
    fn wait_ready(&self, writable: bool);
}
#[cfg(unix)]
impl<T: std::os::fd::AsRawFd> PipeReady for T {
    fn wait_ready(&self, writable: bool) {
        const WAIT_MS: libc::c_int = 100;
        let mut fd = libc::pollfd {
            fd: std::os::fd::AsRawFd::as_raw_fd(self),
            events: if writable {
                libc::POLLOUT
            } else {
                libc::POLLIN
            },
            revents: 0,
        };
        // SAFETY: one live pollfd is passed for this call only; poll does not retain it.
        unsafe { libc::poll(&mut fd, 1, WAIT_MS) };
    }
}
#[cfg(not(unix))]
impl<T> PipeReady for T {
    fn wait_ready(&self, _writable: bool) {
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Waits on the IO completion channel until every thread reports or the budget ends.
/// Returns how many threads are still open; zero also when every sender is gone.
fn wait_for_io(done: &std::sync::mpsc::Receiver<()>, mut open: usize, budget: Duration) -> usize {
    let until = Instant::now() + budget;
    while open > 0 {
        let Some(left) = until.checked_duration_since(Instant::now()) else {
            break;
        };
        match done.recv_timeout(left) {
            Ok(()) => open -= 1,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return 0,
        }
    }
    open
}

fn drain(
    mut source: impl Read + PipeReady,
    job: Arc<Mutex<Job>>,
    stderr: bool,
    stop: Arc<std::sync::atomic::AtomicBool>,
) -> bool {
    let mut buffer = [0; 8192];
    loop {
        if stop.load(std::sync::atomic::Ordering::Acquire) {
            return false;
        }
        match source.read(&mut buffer) {
            Ok(0) => return true,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if stop.load(std::sync::atomic::Ordering::Acquire) {
                    return false;
                }
                source.wait_ready(false);
            }
            Err(_) => return false,
            Ok(n) => {
                if let Ok(mut job) = job.lock() {
                    if !job.active() {
                        return false;
                    }
                    job.append(&buffer[..n], stderr);
                } else {
                    return false;
                }
            }
        }
    }
}

fn supervise_owned(
    mut child: OwnedChild,
    job: Arc<Mutex<Job>>,
    stdin: Vec<u8>,
    timeout: Duration,
    current: impl Fn() -> bool,
    resources: Option<Box<dyn Send>>,
    shell_probe: Option<(SshEndpoint, RemoteFlavor)>,
) {
    let output = child.stdout.take();
    let error = child.stderr.take();
    let input = child.stdin.take();
    if output.as_ref().is_some_and(|pipe| !nonblocking(pipe))
        || error.as_ref().is_some_and(|pipe| !nonblocking(pipe))
        || input.as_ref().is_some_and(|pipe| !nonblocking(pipe))
    {
        if let Ok(mut job) = job.lock() {
            job.state = "unknown";
            job.reason = Some("command_io_remote_outcome_unknown");
            job.remote_unknown = true;
            job.settled_at = Some(Instant::now());
        }
        return;
    }
    let stop_io = Arc::new(std::sync::atomic::AtomicBool::new(false));
    // Each IO thread reports on this channel just before it returns; settlement waits on it.
    let (done_tx, done) = std::sync::mpsc::channel::<()>();
    let out_job = job.clone();
    let out_stop = stop_io.clone();
    let out_done = done_tx.clone();
    let out = std::thread::spawn(move || {
        let result = output.is_some_and(|source| drain(source, out_job, false, out_stop));
        let _ = out_done.send(());
        result
    });
    let err_job = job.clone();
    let err_stop = stop_io.clone();
    let err_done = done_tx.clone();
    let err = std::thread::spawn(move || {
        let result = error.is_some_and(|source| drain(source, err_job, true, err_stop));
        let _ = err_done.send(());
        result
    });
    let write_stop = stop_io.clone();
    let write = std::thread::spawn(move || {
        let result = input.is_some_and(|mut input| {
            let mut bytes = stdin.as_slice();
            while !bytes.is_empty() {
                if write_stop.load(std::sync::atomic::Ordering::Acquire) {
                    return false;
                }
                match input.write(bytes) {
                    Ok(0) => return false,
                    Ok(n) => bytes = &bytes[n..],
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if write_stop.load(std::sync::atomic::Ordering::Acquire) {
                            return false;
                        }
                        input.wait_ready(true);
                    }
                    Err(_) => return false,
                }
            }
            true
        });
        let _ = done_tx.send(());
        result
    });
    let started = Instant::now();
    let (mut state, code, mut reason, mut unknown) = loop {
        let cancelled = job.lock().map(|j| j.cancel).unwrap_or(true);
        let cause = if cancelled {
            Some("cancel_requested_remote_outcome_unknown")
        } else if !current() {
            Some("issuer_retired_remote_outcome_unknown")
        } else if started.elapsed() >= timeout {
            Some("timeout_remote_outcome_unknown")
        } else {
            None
        };
        if let Some(cause) = cause {
            crate::harness::terminate_all(&[child.id()]);
            let _ = child.kill();
            break (
                if cancelled { "cancelled" } else { "unknown" },
                None,
                Some(cause),
                true,
            );
        }
        match child.try_wait() {
            Ok(Some(exit)) => {
                let code = exit.code();
                break (
                    if code.is_none() || code == Some(255) {
                        "unknown"
                    } else {
                        "exited"
                    },
                    code,
                    if code.is_none() || code == Some(255) {
                        Some("ssh_transport_or_signal_remote_outcome_unknown")
                    } else {
                        None
                    },
                    code.is_none() || code == Some(255),
                );
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(_) => {
                crate::harness::terminate_all(&[child.id()]);
                let _ = child.kill();
                break ("unknown", None, Some("process_observation_failed"), true);
            }
        }
    };
    // A proxy child may retain inherited pipes. Never block settlement indefinitely.
    let mut open = wait_for_io(&done, 3, Duration::from_secs(3));
    if open > 0 {
        stop_io.store(true, std::sync::atomic::Ordering::Release);
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            for handle in [&out, &err, &write] {
                // SAFETY: the join handle owns a live thread handle for this call.
                unsafe {
                    windows_sys::Win32::System::IO::CancelSynchronousIo(handle.as_raw_handle() as _);
                }
            }
        }
        open = wait_for_io(&done, open, Duration::from_secs(1));
    }
    let io_ok = if open == 0 {
        let out_ok = out.join().unwrap_or(false);
        let err_ok = err.join().unwrap_or(false);
        let write_ok = write.join().unwrap_or(false);
        out_ok && err_ok && write_ok
    } else {
        // The retirement owner keeps the proxy and jump configuration alive
        // until every inherited pipe operation has actually returned.
        std::thread::spawn(move || {
            let _resources = resources;
            let _ = out.join();
            let _ = err.join();
            let _ = write.join();
        });
        false
    };
    if !io_ok {
        state = "unknown";
        reason = Some("command_io_remote_outcome_unknown");
        unknown = true;
    }
    // try_wait reaps a completed child; a failed kill remains an explicitly unknown outcome.
    if child.try_wait().ok().flatten().is_none() {
        state = "unknown";
        reason = Some("local_process_exit_unconfirmed");
        unknown = true;
    }
    let mut stderr_for_probe = None;
    if let Ok(mut job) = job.lock() {
        job.flush_pending();
        if !unknown && matches!(code, Some(127) | Some(9009)) && shell_probe.is_some() {
            let stderr_bytes: Vec<u8> = job
                .output
                .iter()
                .zip(job.stderr.iter())
                .filter_map(|(&byte, &is_err)| is_err.then_some(byte))
                .collect();
            stderr_for_probe = Some(String::from_utf8_lossy(&stderr_bytes).into_owned());
        }
        job.state = state;
        job.exit_code = code;
        job.reason = reason;
        job.remote_unknown = unknown;
        job.settled_at = Some(Instant::now());
    }
    if let (Some((endpoint, flavor)), Some(stderr)) = (shell_probe, stderr_for_probe) {
        crate::ssh_remote_shell::invalidate_if_missing_shell(&endpoint, flavor, code, &stderr);
    }
}

#[cfg(test)]
fn supervise(
    child: OwnedChild,
    job: Arc<Mutex<Job>>,
    stdin: Vec<u8>,
    timeout: Duration,
    current: impl Fn() -> bool,
) {
    supervise_owned(child, job, stdin, timeout, current, None, None);
}

pub(super) fn call(
    app: &AppHandle,
    request: &Value,
    issuer: &Arc<NativeServiceChannel>,
    taken: &NativeServiceReply,
) -> Result<Value, String> {
    check(request, issuer, taken)?;
    let input = &request["input"];
    let key = key(request)?;
    let room =
        match &key.source {
            SshSource::AssistantThread { thread } => Some(
                crate::control::validate_assistant_source(app, thread, &key.environment)?,
            ),
            _ => None,
        };
    let check_room = || -> Result<(), String> {
        if let (Some((window, owner)), SshSource::AssistantThread { thread }) = (&room, &key.source)
        {
            let (current, issuer) =
                crate::control::validate_assistant_source(app, thread, &key.environment)?;
            if current != *window || !Arc::ptr_eq(owner, &issuer) {
                return Err("Assistant Room source changed".into());
            }
        }
        Ok(())
    };
    let bypassed_approval = std::cell::Cell::new(false);
    // A Room command skips its prompt only under the registered Room's live Full access grant
    // with no exclusions (arbitrary remote commands may conceal any of them).
    let room_full_access = || match &key.source {
        SshSource::AssistantThread { thread } => {
            crate::assistant_standing_consent::room_gate_approved(
                app,
                issuer,
                thread,
                "servers.ssh.execute",
            )
        }
        SshSource::Session { .. } => false,
    };
    let standing_consent = std::cell::Cell::new(false);
    let authorize_current = || -> Result<bool, String> {
        check_room()?;
        let full_access = authorize(request, issuer, taken, bypassed_approval.get())?;
        if standing_consent.get() && !room_full_access() {
            return Err("Native assistant consent changed before execution".into());
        }
        check_room()?;
        Ok(full_access)
    };
    if room.is_some() {
        authorize_current()?;
    }
    let action = request["action"].as_str().ok_or("SSH action required")?;
    if action != "servers.ssh.execute" {
        exact(
            input,
            if action == "servers.ssh.status" {
                &["requestId", "offset", "maxBytes"]
            } else {
                &["requestId"]
            },
        )?;
        if action == "servers.ssh.cancel" {
            authorize_current()?;
            let mut jobs = jobs().lock().map_err(|_| "SSH executions unavailable")?;
            let job = cancel_or_reserve(&mut jobs, &key, issuer)?;
            drop(jobs);
            let result =
                job.lock()
                    .map_err(|_| "SSH execution unavailable")?
                    .result(&key.request, 0, 16384);
            return Ok(result);
        }
        let job = jobs()
            .lock()
            .map_err(|_| "SSH executions unavailable")?
            .get(&key)
            .cloned()
            .ok_or("SSH execution not found; restart clears receipts and never replays commands")?;
        job.lock()
            .map_err(|_| "SSH execution unavailable")?
            .authorize_issuer(issuer)?;
        let offset = number(input, "offset", 0, 0, u64::MAX)?;
        let max = number(input, "maxBytes", 16384, 1, 65536)? as usize;
        return Ok(job.lock().map_err(|_| "SSH execution unavailable")?.result(
            &key.request,
            offset,
            max,
        ));
    }
    exact(input, &["id", "requestId", "command", "timeoutSeconds"])?;
    let server = text(input, "id", 300)?;
    let script = text(input, "command", 16384)?;
    if script.trim().is_empty() {
        return Err("SSH command is empty".into());
    }
    let timeout = number(input, "timeoutSeconds", 60, 1, 300)?;
    let signature = serde_json::to_string(&json!([server, script, timeout]))
        .map_err(|_| "Invalid SSH command")?;
    let activity_owner = match (&key.source, request["cwd"].as_str()) {
        (SshSource::Session { session, .. }, Some(cwd)) => {
            crate::control::conversation_ssh_activity_owner(app, session, cwd, &key.environment)
                .ok()
        }
        _ => None,
    };
    let endpoint = crate::ssh_security::prepare_endpoint(
        crate::server_inventory::resolve_ssh_endpoint(app, &server)?,
    )?;
    let reviewed_digest = endpoint_digest(&endpoint)?;
    // Validates the request now; the shell is resolved on the server after approval.
    let declared = endpoint
        .runtime_configuration
        .as_ref()
        .and_then(|c| c.shell_kind);
    prepare(
        &endpoint,
        &script,
        match declared {
            Some(RemoteShellKind::Powershell) => RemoteFlavor::PowerShell(PowerShellProgram::Pwsh),
            _ => RemoteFlavor::Posix,
        },
    )?;
    let job = {
        let mut jobs = jobs().lock().map_err(|_| "SSH executions unavailable")?;
        evict_expired(&mut jobs, Instant::now());
        if let Some(job) = jobs.get(&key) {
            let job = job.lock().map_err(|_| "SSH execution unavailable")?;
            job.replay(issuer, &signature, &reviewed_digest)?;
            return Ok(job.result(&key.request, 0, 16384));
        }
        if jobs.cancellation_capacity_exhausted
            || jobs.len() >= MAX_JOBS
            || jobs
                .values()
                .filter(|j| j.lock().map(|j| j.active()).unwrap_or(true))
                .count()
                >= MAX_ACTIVE
        {
            return Err(
                "SSH execution capacity reached; existing receipts are retained to prevent replay"
                    .into(),
            );
        }
        let job = Arc::new(Mutex::new(Job {
            issuer: issuer.clone(),
            activity_owner,
            created_at: Instant::now(),
            created_at_epoch_ms: epoch_ms(),
            server: server.clone(),
            signature,
            endpoint_digest: reviewed_digest.clone(),
            state: "pendingApproval",
            exit_code: None,
            reason: None,
            remote_unknown: false,
            cancel: false,
            output: Vec::new(),
            stderr: Vec::new(),
            pending_stdout: Vec::new(),
            pending_stderr: Vec::new(),
            output_full: false,
            total: 0,
            settled_at: None,
            approved_by: None,
        }));
        jobs.insert(key.clone(), job.clone());
        job
    };
    let conversation: ConversationKey = (key.environment.clone(), key.source.clone());
    let start = (|| -> Result<(), String> {
        let full_access = authorize_current()?;
        bypassed_approval.set(full_access);
        standing_consent.set(!full_access && room_full_access());
        let approved_by = if full_access {
            "sessionFullAccess"
        } else if standing_consent.get() {
            "standingConsent"
        } else {
            "owner"
        };
        check(request, issuer, taken)?;
        check_room()?;
        let shell = match declared {
            Some(kind) => format!("{kind:?}"),
            None => "Detected on the server (sh, else PowerShell)".to_owned(),
        };
        let source = match &key.source {
            SshSource::Session { project, session } => format!(
                "Project: {}\nSession: {}",
                literal(project),
                literal(session)
            ),
            SshSource::AssistantThread { thread } => format!("Assistant Room: {}", literal(thread)),
        };
        let message=format!("Run this exact command on saved SSH server?\n\nServer ID: {}\nTarget: {}@{}:{}\n{}\nShell: {:?}\nTimeout: {} seconds\n\nCommand (escaped literal):\n{}\n\nThis can change remote files and services. Command output will be disclosed to the calling AI conversation. Cancellation stops local SSH; remote work may continue.",literal(&server),literal(endpoint.user.as_deref().unwrap_or("(default)")),literal(&endpoint.host),endpoint.port,source,shell,timeout,literal(&script));
        // At most one open approval dialog per conversation; others queue here.
        let approved = if full_access || standing_consent.get() {
            true
        } else {
            let slot = loop {
                if job.lock().map_err(|_| "SSH execution unavailable")?.cancel {
                    break None;
                }
                check(request, issuer, taken)?;
                check_room()?;
                if let Some(slot) = ApprovalSlot::try_take(&conversation) {
                    break Some(slot);
                }
                std::thread::sleep(Duration::from_millis(100));
            };
            let approved = match slot {
                None => false,
                Some(slot) => {
                    let _slot = slot;
                    crate::control::owner_approval::ask_conversation(
                        app,
                        request,
                        crate::control::owner_approval::Prompt {
                            title: "SSH command approval",
                            message: &message,
                            confirm: "Run this exact command",
                            cancel: "Cancel",
                        },
                        || {
                            if job.lock().map_err(|_| "SSH execution unavailable")?.cancel {
                                return Err("SSH command cancelled".into());
                            }
                            check(request, issuer, taken)?;
                            check_room()
                        },
                    )?
                }
            };
            approved
        };
        if !approved {
            let mut j = job.lock().map_err(|_| "SSH execution unavailable")?;
            j.state = "cancelled";
            j.reason = Some(if j.cancel {
                "cancelled_before_start"
            } else {
                "owner_declined"
            });
            j.settled_at = Some(Instant::now());
            return Ok(());
        }
        job.lock()
            .map_err(|_| "SSH execution unavailable")?
            .approved_by = Some(approved_by);
        if approved_by != "owner" {
            log::info!(
                "SSH command admitted without a prompt ({approved_by}); request {}",
                literal(&key.request)
            );
        }
        authorize_current()?;
        if endpoint_digest(&crate::server_inventory::resolve_ssh_endpoint(
            app, &server,
        )?)? != reviewed_digest
        {
            return Err(
                "SSH target configuration changed; use a new requestId and review again".into(),
            );
        }
        check(request, issuer, taken)?;
        check_room()?;
        // Without a declared shell type, sh is used when present, else PowerShell (Windows OpenSSH).
        // Each shell probe starts its own one-shot proxy lease so the command's lease below stays unused.
        let flavor = crate::ssh_remote_shell::resolve_declared(&endpoint, declared, None)?;
        // Anonymous proxy only. No credentials are read, imported, or borrowed from a terminal.
        let proxy = crate::ssh_security::start_http_proxy_authorized(&endpoint, None)?;
        let (mut command, stdin) = prepare(&endpoint, &script, flavor)?;
        if let Some(proxy) = &proxy {
            command.envs(proxy.environment());
        }
        authorize_current()?;
        let host = app
            .try_state::<crate::pty::PtyHost>()
            .ok_or("Native SSH process owner unavailable")?;
        // Keep shutdown excluded until the new supervisor is registered for reaping.
        let _spawn_gate = SPAWN_GATE
            .lock()
            .map_err(|_| "SSH spawn admission unavailable")?;
        let mut state = job.lock().map_err(|_| "SSH execution unavailable")?;
        if state.cancel {
            state.state = "cancelled";
            state.reason = Some("cancelled_before_start");
            state.settled_at = Some(Instant::now());
            return Ok(());
        }
        let child = OwnedChild(issuer.admit(|| {
            if STOPPED.load(std::sync::atomic::Ordering::Acquire) {
                return Err("SSH execution service is shutting down".into());
            }
            #[cfg(windows)]
            let spawned = crate::windows::spawn_managed(&mut command);
            #[cfg(not(windows))]
            let spawned = command.spawn();
            spawned.map_err(|_| "SSH process could not start".to_owned())
        })?);
        state.state = "running";
        drop(state);
        let job = job.clone();
        let issuer = issuer.clone();
        // Supervisor owns process, endpoint temporary jump config, and all drains until settlement.
        let shell_probe = Some((endpoint.clone(), flavor));
        let supervisor = std::thread::spawn(move || {
            supervise_owned(
                child,
                job,
                stdin,
                Duration::from_secs(timeout),
                || !STOPPED.load(std::sync::atomic::Ordering::Acquire) && issuer.is_current(),
                Some(Box::new((endpoint, proxy))),
                shell_probe,
            );
        });
        host.track_reaper(supervisor);
        Ok(())
    })();
    if let Err(error) = start {
        if let Ok(mut j) = job.lock() {
            if j.state == "pendingApproval" {
                j.state = "failed";
                j.reason = Some("approval_or_start_failed");
                j.settled_at = Some(Instant::now());
            }
        }
        return Err(error);
    }
    let result =
        job.lock()
            .map_err(|_| "SSH execution unavailable")?
            .result(&key.request, 0, 16384);
    Ok(result)
}

/// Read only the AI command receipts originally admitted for this desktop page and session.
#[tauri::command]
pub(crate) fn server_ssh_session_activity(
    window: tauri::WebviewWindow,
    session_id: String,
    server_id: String,
) -> Result<Vec<Value>, String> {
    let mut registry = jobs().lock().map_err(|_| "SSH executions unavailable")?;
    evict_expired(&mut registry, Instant::now());
    let candidates: Vec<_> = registry
        .iter()
        .filter(|(key, _)| {
            matches!(&key.source, SshSource::Session { session, .. } if session == &session_id)
        })
        .map(|(key, job)| (key.request.clone(), job.clone()))
        .collect();
    drop(registry);
    if candidates.is_empty() {
        return Ok(vec![]);
    }
    let owner = crate::control::receipts::existing(&window)?;
    let mut snapshots: Vec<_> = candidates
        .into_iter()
        .filter_map(|(request, job)| {
            let state = job.lock().ok()?;
            if !state.activity_owned_by(&server_id, &owner) {
                return None;
            }
            let order = std::cmp::Reverse((state.active(), state.created_at));
            drop(state);
            Some((order, request, job))
        })
        .collect();
    snapshots.sort_unstable_by_key(|(order, _, _)| *order);
    Ok(snapshots
        .into_iter()
        .take(4)
        .filter_map(|(_, request, job)| {
            let state = job.lock().ok()?;
            if !state.activity_owned_by(&server_id, &owner) {
                return None;
            }
            state.activity(&request)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn desktop_activity_keeps_the_exact_window_and_saved_target_and_bounds_output() {
        let owner = Arc::new(crate::control::receipts::WindowIssuer::default());
        let sibling = Arc::new(crate::control::receipts::WindowIssuer::default());
        let mut job = fixture_job();
        job.activity_owner = Some(owner.clone());
        job.created_at_epoch_ms = 1_700_000_000_000;
        job.signature = json!([job.server, "printf 'test'", 60]).to_string();
        job.append("☕".repeat(10_000).as_bytes(), false);
        assert!(job.activity_owned_by(&job.server, &owner));
        assert!(!job.activity_owned_by(&job.server, &sibling));
        assert!(!job.activity_owned_by("different-target", &owner));
        let view = job.activity("request").unwrap();
        assert_eq!(view["startedAt"], 1_700_000_000_000_u64);
        assert_eq!(view["command"], "printf 'test'");
        let output = view["output"].as_str().unwrap();
        assert!(output.len() <= 24 * 1024 && !output.contains('\u{fffd}'));
        assert_eq!(view["truncated"], true);
    }
    #[test]
    fn only_trusted_full_access_skips_approval_and_downgrades_stop_execution() {
        assert_eq!(
            ssh_permission(&json!({"authorized":false}), false),
            Ok(false)
        );
        assert!(ssh_permission(&json!({"authorized":false}), true).is_err());
        assert_eq!(
            ssh_authorization(&json!({"authorized":true,"fullAccess":true}), false),
            Ok(true)
        );
        assert_eq!(
            ssh_authorization(&json!({"authorized":true,"fullAccess":false}), false),
            Ok(false)
        );
        assert_eq!(
            ssh_authorization(&json!({"authorized":true}), false),
            Ok(false)
        );
        for value in [
            json!({"authorized":true}),
            json!({"authorized":true,"fullAccess":false}),
        ] {
            assert!(ssh_authorization(&value, true).is_err());
        }
        for value in [
            json!({"authorized":false,"fullAccess":true}),
            json!({"authorized":true,"fullAccess":"true"}),
            json!({"authorized":true,"fullAccess":true,"extra":true}),
            Value::Null,
        ] {
            assert!(ssh_authorization(&value, false).is_err());
        }
    }
    fn fixture_job() -> Job {
        Job {
            issuer: NativeServiceChannel::for_test(),
            activity_owner: None,
            created_at: Instant::now(),
            created_at_epoch_ms: epoch_ms(),
            server: "s".into(),
            signature: "command".into(),
            endpoint_digest: "digest".into(),
            state: "running",
            exit_code: None,
            reason: None,
            remote_unknown: false,
            cancel: false,
            output: vec![],
            stderr: vec![],
            pending_stdout: vec![],
            pending_stderr: vec![],
            output_full: false,
            total: 0,
            settled_at: None,
            approved_by: None,
        }
    }
    #[test]
    fn status_receipt_names_who_admitted_the_command() {
        let mut job = fixture_job();
        assert_eq!(job.result("r", 0, 16)["approvedBy"], Value::Null);
        for by in ["owner", "sessionFullAccess", "standingConsent"] {
            job.approved_by = Some(by);
            assert_eq!(job.result("r", 0, 16)["approvedBy"], by);
        }
    }
    #[test]
    fn replay_is_exact_and_replacement_issuer_cannot_adopt_results() {
        let job = fixture_job();
        assert!(job.replay(&job.issuer, "command", "digest").is_ok());
        assert!(job.replay(&job.issuer, "changed", "digest").is_err());
        assert!(job.replay(&job.issuer, "command", "changed").is_err());
        assert!(job
            .replay(&NativeServiceChannel::for_test(), "command", "digest")
            .is_err());
    }
    #[test]
    fn cancel_before_execute_retains_exact_issuer_tombstone_without_start_or_replay() {
        let key = Key {
            environment: "host".into(),
            source: SshSource::AssistantThread {
                thread: "room".into(),
            },
            request: "original".into(),
        };
        let issuer = NativeServiceChannel::for_test();
        let mut jobs = Jobs::new();
        let reserved = cancel_or_reserve(&mut jobs, &key, &issuer).unwrap();
        {
            let job = reserved.lock().unwrap();
            assert_eq!(job.state, "cancelled");
            assert_eq!(job.reason, Some("cancelled_before_start"));
            assert!(!job.active());
            assert!(!job.remote_unknown);
            assert!(job.replay(&issuer, "delayed-command", "digest").is_err());
        }
        evict_expired(
            &mut jobs,
            Instant::now() + SETTLED_TTL + Duration::from_secs(1),
        );
        assert!(jobs.contains_key(&key));
        assert!(Arc::ptr_eq(
            &reserved,
            &cancel_or_reserve(&mut jobs, &key, &issuer).unwrap()
        ));
        assert!(cancel_or_reserve(&mut jobs, &key, &NativeServiceChannel::for_test()).is_err());
    }
    #[test]
    fn cancellation_capacity_cannot_allow_delayed_execution_after_receipts_expire() {
        let issuer = NativeServiceChannel::for_test();
        let make_key = |request: String| Key {
            environment: "host".into(),
            source: SshSource::AssistantThread {
                thread: "room".into(),
            },
            request,
        };
        let mut jobs = Jobs::new();
        for index in 0..MAX_JOBS {
            let mut job = fixture_job();
            job.state = "failed";
            job.settled_at = Some(Instant::now());
            jobs.insert(make_key(index.to_string()), Arc::new(Mutex::new(job)));
        }
        assert!(cancel_or_reserve(&mut jobs, &make_key("delayed".into()), &issuer).is_err());
        evict_expired(
            &mut jobs,
            Instant::now() + SETTLED_TTL + Duration::from_secs(1),
        );
        assert!(jobs.is_empty());
        assert!(jobs.cancellation_capacity_exhausted);
    }
    #[test]
    fn settled_receipts_expire_without_evicting_active_jobs() {
        let now = Instant::now();
        let make_key = |request: &str| Key {
            environment: "host".into(),
            source: SshSource::Session {
                project: "project".into(),
                session: "session".into(),
            },
            request: request.into(),
        };
        let mut settled = fixture_job();
        settled.state = "failed";
        settled.settled_at = Some(now);
        let issuer = settled.issuer.clone();
        let mut jobs = Jobs::new();
        jobs.insert(make_key("settled"), Arc::new(Mutex::new(settled)));
        jobs.insert(make_key("active"), Arc::new(Mutex::new(fixture_job())));
        let mut unknown = fixture_job();
        unknown.state = "unknown";
        unknown.remote_unknown = true;
        unknown.settled_at = Some(now);
        jobs.insert(make_key("unknown"), Arc::new(Mutex::new(unknown)));
        evict_expired(&mut jobs, now + SETTLED_TTL - Duration::from_nanos(1));
        assert!(jobs[&make_key("settled")]
            .lock()
            .unwrap()
            .replay(&issuer, "command", "digest")
            .is_ok());
        evict_expired(&mut jobs, now + SETTLED_TTL);
        assert!(!jobs.contains_key(&make_key("settled")));
        assert!(jobs.contains_key(&make_key("active")));
        assert!(jobs.contains_key(&make_key("unknown")));
    }
    #[test]
    fn receipt_key_separates_project_session_and_environment() {
        let base = json!({"environmentId":"host","cwd":"project","sessionId":"session","input":{"requestId":"r"}});
        let original = key(&base).unwrap();
        for field in ["environmentId", "cwd", "sessionId"] {
            let mut other = base.clone();
            other[field] = json!("other");
            assert!(original != key(&other).unwrap());
        }
        let room = json!({"environmentId":"host","threadId":"session","input":{"requestId":"r"}});
        assert!(original != key(&room).unwrap());
        let mut other_thread = room.clone();
        other_thread["threadId"] = json!("other");
        assert!(key(&room).unwrap() != key(&other_thread).unwrap());
        let mut forged = room.clone();
        forged["sessionId"] = json!("session");
        assert!(key(&forged).is_err());
    }
    #[test]
    fn output_preserves_stream_identity() {
        let mut job = fixture_job();
        job.append(b"out", false);
        job.append(b"error", true);
        let page = job.result("r", 0, 99);
        assert_eq!(page["output"], "outerror");
        assert_eq!(page["stdout"], "out");
        assert_eq!(page["stderr"], "error");
    }
    #[test]
    fn owned_child() {
        match std::env::var("BYCODA_SSH_EXEC_TEST_CHILD").ok().as_deref() {
            Some("exit255") => std::process::exit(255),
            Some("sleep") => std::thread::sleep(Duration::from_secs(30)),
            Some("output") => {
                println!("owned-output");
                eprintln!("owned-error");
            }
            Some("missing-user-cmd") => {
                if let Ok(path) = std::env::var("BYCODA_SSH_EXEC_TEST_RUNS") {
                    use std::io::Write;
                    let mut file = std::fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(path)
                        .unwrap();
                    writeln!(file, "ran").unwrap();
                }
                eprintln!("sh: 1: git: not found");
                std::process::exit(127);
            }
            Some("missing-shell-cmd") => {
                if let Ok(path) = std::env::var("BYCODA_SSH_EXEC_TEST_RUNS") {
                    use std::io::Write;
                    let mut file = std::fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(path)
                        .unwrap();
                    writeln!(file, "ran").unwrap();
                }
                eprintln!("bash: pwsh: command not found");
                std::process::exit(127);
            }
            _ => {}
        }
    }
    fn child(mode: &str) -> OwnedChild {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "conversation_tools_bridge::ssh_execution::tests::owned_child",
                "--nocapture",
            ])
            .env("BYCODA_SSH_EXEC_TEST_CHILD", mode)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::hide_window_console(&mut command);
        OwnedChild(command.spawn().unwrap())
    }
    #[test]
    fn owned_process_output_and_exit255_are_observed() {
        let job = Arc::new(Mutex::new(fixture_job()));
        supervise(
            child("output"),
            job.clone(),
            vec![],
            Duration::from_secs(5),
            || true,
        );
        {
            let j = job.lock().unwrap();
            assert_eq!(j.state, "exited");
            assert_eq!(j.exit_code, Some(0));
            assert!(!j.remote_unknown);
            let result = j.result("r", 0, 65536);
            assert!(result["stdout"].as_str().unwrap().contains("owned-output"));
            assert!(result["stderr"].as_str().unwrap().contains("owned-error"));
        }
        let job = Arc::new(Mutex::new(fixture_job()));
        supervise(
            child("exit255"),
            job.clone(),
            vec![],
            Duration::from_secs(5),
            || true,
        );
        let j = job.lock().unwrap();
        assert_eq!(j.state, "unknown");
        assert!(j.remote_unknown);
        assert_eq!(j.exit_code, Some(255));
    }
    #[test]
    fn owned_process_cancel_timeout_and_revocation_stay_unknown() {
        for cause in ["cancel", "timeout", "revoked"] {
            let job = Arc::new(Mutex::new(fixture_job()));
            if cause == "cancel" {
                job.lock().unwrap().cancel = true;
            }
            supervise(
                child("sleep"),
                job.clone(),
                vec![],
                if cause == "timeout" {
                    Duration::ZERO
                } else {
                    Duration::from_secs(5)
                },
                || cause != "revoked",
            );
            let j = job.lock().unwrap();
            assert!(j.remote_unknown);
            assert!(matches!(j.state, "cancelled" | "unknown"));
            assert!(j.reason.is_some());
        }
    }
    /// #500: IO threads report completion on a channel instead of being polled.
    #[test]
    fn io_completion_wait_counts_reports_and_gives_up_at_its_budget() {
        let (done, reports) = std::sync::mpsc::channel();
        done.send(()).unwrap();
        done.send(()).unwrap();
        assert_eq!(wait_for_io(&reports, 2, Duration::from_secs(1)), 0);
        done.send(()).unwrap();
        // One report of three arrives; the budget ends with two still open.
        assert_eq!(wait_for_io(&reports, 3, Duration::from_millis(30)), 2);
        // Every sender gone means no thread can still report.
        drop(done);
        assert_eq!(wait_for_io(&reports, 3, Duration::from_secs(1)), 0);
    }
    #[test]
    fn strict_request_and_bounds() {
        assert!(request_id(&json!({"requestId":"safe_123-X"})).is_ok());
        for id in ["", "bad/id", "a\nb"] {
            assert!(request_id(&json!({"requestId":id})).is_err());
        }
        assert!(number(&json!({"timeoutSeconds":301}), "timeoutSeconds", 60, 1, 300).is_err());
        assert!(exact(&json!({"approve":true}), &["requestId"]).is_err());
    }
    #[test]
    fn literal_blocks_control_and_bidi_spoofing() {
        let shown = literal("printf \"x\"\n\u{202e}danger");
        assert!(!shown.contains('\n'));
        assert!(!shown.contains('\u{202e}'));
        assert!(shown.contains("\\u{a}"));
        assert!(shown.contains("\\\"x\\\""));
    }
    #[test]
    fn output_is_bounded_and_cursor_is_bytes() {
        let mut job = Job {
            issuer: NativeServiceChannel::for_test(),
            activity_owner: None,
            created_at: Instant::now(),
            created_at_epoch_ms: epoch_ms(),
            server: "s".into(),
            signature: "s".into(),
            endpoint_digest: "d".into(),
            state: "running",
            exit_code: None,
            reason: None,
            remote_unknown: false,
            cancel: false,
            output: Vec::new(),
            stderr: Vec::new(),
            pending_stdout: Vec::new(),
            pending_stderr: Vec::new(),
            output_full: false,
            total: 0,
            settled_at: None,
            approved_by: None,
        };
        job.append(&vec![b'x'; OUTPUT_LIMIT + 99], false);
        let page = job.result("r", 100, 12);
        assert_eq!(job.output.len(), OUTPUT_LIMIT);
        assert_eq!(page["cursor"], 112);
        assert_eq!(page["truncated"], true);
        assert_eq!(page["totalBytes"], OUTPUT_LIMIT + 99);
        assert_eq!(page["output"], "xxxxxxxxxxxx");
    }
    #[test]
    fn prepared_command_names_the_resolved_remote_shell() {
        let endpoint = SshEndpoint {
            host: "fixture.invalid".into(),
            port: 22,
            ..Default::default()
        };
        let remote = |flavor| {
            let (command, input) = prepare(&endpoint, "Get-Service", flavor).unwrap();
            let last = command
                .get_args()
                .last()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            (last, String::from_utf8(input).unwrap())
        };
        let (shell, input) = remote(RemoteFlavor::PowerShell(
            PowerShellProgram::WindowsPowerShell,
        ));
        assert_eq!(
            shell,
            "powershell.exe -NoLogo -NoProfile -NonInteractive -Command -"
        );
        assert_eq!(input, "Get-Service\n");
        assert!(remote(RemoteFlavor::Posix).0.starts_with("sh -c "));
    }
    #[test]
    fn configuration_digest_binds_target_and_runtime() {
        let mut endpoint = SshEndpoint {
            host: "fixture.invalid".into(),
            port: 22,
            ..Default::default()
        };
        let initial = endpoint_digest(&endpoint).unwrap();
        endpoint.port = 2222;
        assert_ne!(initial, endpoint_digest(&endpoint).unwrap());
        endpoint.port = 22;
        endpoint.runtime_configuration =
            Some(Arc::new(crate::ssh_security::RuntimeConfiguration {
                digest: "new".into(),
                environment: vec![],
                shell_kind: Some(RemoteShellKind::Posix),
                provenance: Default::default(),
            }));
        assert_ne!(initial, endpoint_digest(&endpoint).unwrap());
    }
    #[test]
    fn missing_user_command_keeps_cache_and_missing_shell_invalidates_without_replaying() {
        let root = std::env::temp_dir().join(format!(
            "bycoda-ssh-exec-cache-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&root).unwrap();

        let spawn_tracked = |mode: &str, run_log: &std::path::Path| -> OwnedChild {
            let mut command = Command::new(std::env::current_exe().unwrap());
            command
                .args([
                    "--exact",
                    "conversation_tools_bridge::ssh_execution::tests::owned_child",
                    "--nocapture",
                ])
                .env("BYCODA_SSH_EXEC_TEST_CHILD", mode)
                .env("BYCODA_SSH_EXEC_TEST_RUNS", run_log)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            crate::hide_window_console(&mut command);
            OwnedChild(command.spawn().unwrap())
        };

        // 1. Missing user command (`sh: 1: git: not found`) keeps the cached POSIX shell and runs once.
        let posix_endpoint = SshEndpoint {
            host: format!("keep-cache-{}.invalid", uuid::Uuid::new_v4()),
            port: 22,
            ..Default::default()
        };
        crate::ssh_remote_shell::seed_cache_for_test(&posix_endpoint, false, RemoteFlavor::Posix);
        let user_log = root.join("user-runs.txt");
        let job = Arc::new(Mutex::new(fixture_job()));
        supervise_owned(
            spawn_tracked("missing-user-cmd", &user_log),
            job.clone(),
            vec![],
            Duration::from_secs(5),
            || true,
            None,
            Some((posix_endpoint.clone(), RemoteFlavor::Posix)),
        );
        assert_eq!(job.lock().unwrap().exit_code, Some(127));
        assert_eq!(
            std::fs::read_to_string(&user_log).unwrap().lines().count(),
            1
        );
        assert_eq!(
            crate::ssh_remote_shell::cache_entry_for_test(&posix_endpoint, false),
            Some(RemoteFlavor::Posix)
        );

        // 2. Missing shell executable (`bash: pwsh: command not found`) invalidates cache and runs once.
        let pwsh_endpoint = SshEndpoint {
            host: format!("drop-cache-{}.invalid", uuid::Uuid::new_v4()),
            port: 22,
            ..Default::default()
        };
        let pwsh_flavor = RemoteFlavor::PowerShell(PowerShellProgram::Pwsh);
        crate::ssh_remote_shell::seed_cache_for_test(&pwsh_endpoint, true, pwsh_flavor);
        let shell_log = root.join("shell-runs.txt");
        let job = Arc::new(Mutex::new(fixture_job()));
        supervise_owned(
            spawn_tracked("missing-shell-cmd", &shell_log),
            job.clone(),
            vec![],
            Duration::from_secs(5),
            || true,
            None,
            Some((pwsh_endpoint.clone(), pwsh_flavor)),
        );
        assert_eq!(job.lock().unwrap().exit_code, Some(127));
        assert_eq!(
            std::fs::read_to_string(&shell_log).unwrap().lines().count(),
            1
        );
        assert_eq!(
            crate::ssh_remote_shell::cache_entry_for_test(&pwsh_endpoint, true),
            None
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
