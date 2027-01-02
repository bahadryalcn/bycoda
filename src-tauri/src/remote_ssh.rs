use crate::ssh_askpass::Askpass;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, PoisonError, TryLockError,
};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshTarget {
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    pub port: Option<u16>,
    pub remote_port: u16,
    /// A second way to the same machine, such as its Tailscale address next
    /// to its home-network one. Whichever answers is used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alternate: Option<String>,
    /// Set only on the address being dialled: the name its host key is
    /// filed under, so the alternate address uses the primary's known key.
    #[serde(skip)]
    pub host_key_alias: Option<String>,
}

/// Every way to the machine in its preferred order: the saved address, its
/// other address, then the ones its Host taught (`remote_routes`), filtered and
/// ordered by the owner's route settings. The others check the host key filed
/// for the saved address.
pub(crate) fn candidates(target: &SshTarget) -> Vec<SshTarget> {
    candidates_with_primary_config(target).0
}

/// The machine's addresses before the owner's route settings and without the
/// host key name the others are checked against: the saved one is always first.
fn raw_candidates(target: &SshTarget) -> Vec<SshTarget> {
    let primary = SshTarget {
        alternate: None,
        host_key_alias: target.host_key_alias.clone(),
        ..target.clone()
    };
    let host = |value: &str| {
        value
            .rsplit_once('@')
            .map_or(value, |(_, host)| host)
            .trim()
            .to_ascii_lowercase()
    };
    let mut seen = vec![host(&target.target)];
    let mut found = vec![primary];
    let alternate = target
        .alternate
        .as_deref()
        .map(str::trim)
        .filter(|alternate| !alternate.is_empty() && *alternate != target.target)
        .map(|alternate| (alternate.to_string(), target.port));
    let learned = crate::remote_routes::learned(target)
        .into_iter()
        .map(|route| (route.target, route.port.or(target.port)));
    for (address, port) in alternate.into_iter().chain(learned) {
        if seen.contains(&host(&address)) {
            continue;
        }
        seen.push(host(&address));
        found.push(SshTarget {
            target: address,
            port,
            alternate: None,
            host_key_alias: None,
            ..target.clone()
        });
    }
    found
}

fn candidates_with_primary_config(target: &SshTarget) -> (Vec<SshTarget>, Option<String>) {
    let mut found = raw_candidates(target);
    let mut primary_config = None;
    if let [primary, others @ ..] = found.as_mut_slice() {
        if !others.is_empty() {
            let alias = primary.host_key_alias.clone().or_else(|| {
                primary_config = ssh_config_dump(primary);
                primary_config
                    .as_deref()
                    .and_then(known_host_key_name_from_config)
            });
            for other in others {
                other.host_key_alias = alias.clone();
            }
        }
    }
    (crate::remote_routes::arrange(target, found), primary_config)
}

/// The addresses to try, in order: `candidates`, each moved ahead of the saved
/// one only when the saved one's SSH port is silent and this one answers. All
/// are checked at once, so an unreachable address costs its timeout only once.
/// A machine with one address and nothing learned has just that one.
/// A reconnect uses `reconnect_order` instead, which does not wait for all.
pub fn dial_order(target: &SshTarget) -> Vec<SshTarget> {
    let (candidates, primary_config) = candidates_with_primary_config(target);
    if candidates.len() == 1 {
        return candidates;
    }
    let probes: Vec<_> = candidates
        .iter()
        .cloned()
        .map(|candidate| {
            let cached_dump = (candidate.target == target.target && candidate.port == target.port)
                .then(|| primary_config.clone())
                .flatten();
            let (send, receive) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let reachable = match cached_dump {
                    Some(dump) => ssh_server_reachable_from_dump(&dump, None),
                    None => ssh_server_reachable(&candidate),
                };
                let _ = send.send(reachable);
            });
            receive
        })
        .collect();
    let answers: Vec<Option<bool>> = probes
        .into_iter()
        .map(|probe| probe.recv().ok().flatten())
        .collect();
    rank_dials_with_reachability_for(Some(&target.target), candidates, answers, false)
        .into_iter()
        .map(|(dial, _)| dial)
        .collect()
}

#[cfg(test)]
fn rank_dials(
    candidates: Vec<SshTarget>,
    answers: Vec<Option<bool>>,
    skip_silent: bool,
) -> Vec<SshTarget> {
    rank_dials_with_reachability_for(None, candidates, answers, skip_silent)
        .into_iter()
        .map(|(dial, _)| dial)
        .collect()
}

fn rank_dials_with_reachability_for(
    saved_target: Option<&str>,
    candidates: Vec<SshTarget>,
    answers: Vec<Option<bool>>,
    skip_silent: bool,
) -> Vec<(SshTarget, Option<bool>)> {
    // The saved address keeps first place unless its port is known to be silent.
    let rank = |index: usize, answer: Option<bool>| match answer {
        Some(true) => 0,
        None if index == 0 => 0,
        None => 1,
        Some(false) => 2,
    };
    let mut order: Vec<(usize, SshTarget)> = candidates.into_iter().enumerate().collect();
    order.sort_by_key(|(index, _)| rank(*index, answers[*index]));
    if skip_silent {
        // Keep the preferred route when all probes failed so SSH can still
        // succeed after a transient outage or return its own diagnosis. When a
        // learned address (such as a stale LAN route) was promoted ahead of the
        // owner's saved address, try the saved address first and still keep the
        // preferred one so an unreachable learned IP never starves Tailscale.
        let usable = order
            .iter()
            .take_while(|(index, _)| answers[*index] != Some(false))
            .count();
        if usable > 0 {
            order.truncate(usable);
        } else if let Some(saved_pos) = saved_target.and_then(|saved| {
            order
                .iter()
                .enumerate()
                .skip(1)
                .find(|(_, (_, dial))| dial.target == saved)
                .map(|(pos, _)| pos)
        }) {
            let saved_entry = order.remove(saved_pos);
            let preferred_entry = order.remove(0);
            order = vec![saved_entry, preferred_entry];
        } else {
            order.truncate(1);
        }
    }
    order
        .into_iter()
        .map(|(index, dial)| (dial, answers[index]))
        .collect()
}

/// The name ssh files the primary address's host key under: its
/// HostKeyAlias when the config sets one (used verbatim by ssh), else the host
/// name it dials, written `[host]:port` for any port but 22 as OpenSSH files it.
fn known_host_key_name_from_config(output: &str) -> Option<String> {
    let mut hostname = None;
    let mut port = None;
    for line in output.lines() {
        match line.split_once(' ') {
            Some(("hostkeyalias", value)) if !value.trim().eq_ignore_ascii_case("none") => {
                return Some(value.trim().to_string());
            }
            Some(("hostname", value)) => hostname = Some(value.trim().to_string()),
            Some(("port", value)) => port = value.trim().parse::<u16>().ok(),
            _ => {}
        }
    }
    hostname.map(|host| match port {
        Some(port) if port != 22 => format!("[{host}]:{port}"),
        _ => host,
    })
}

/// Accepts an empty alternate as none; otherwise it must be a valid target too.
pub fn validate_alternate(
    alternate: Option<&str>,
    port: Option<u16>,
) -> Result<Option<String>, String> {
    match alternate.map(str::trim).filter(|value| !value.is_empty()) {
        None => Ok(None),
        Some(value) => validate_target(value, port).map(Some),
    }
}

pub fn validate_target(target: &str, port: Option<u16>) -> Result<String, String> {
    let target = target.trim();
    if target.is_empty()
        || target.len() > 255
        || target.starts_with('-')
        || port == Some(0)
        || !target
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-@:[ ]".contains(&b) && b != b' ')
        || target.matches('@').count() > 1
        || target.starts_with('@')
        || target.ends_with('@')
    {
        return Err(
            "Enter an SSH hostname or alias, such as user@my-mac-mini, and a valid port.".into(),
        );
    }
    Ok(target.into())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub id: String,
    pub message: String,
    pub confirm: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    pub id: String,
    pub message: String,
    /// What the job does: `add`, `update` or `reconnect`. The UI lists that flow's steps.
    pub flow: &'static str,
    /// The step in progress: `connect`, `install`, `update`, `pair` or `open`.
    pub step: &'static str,
    pub prompt: Option<Prompt>,
    pub done: bool,
    pub error: Option<String>,
    pub machine: Option<crate::remote::Machine>,
    pub enabled_background_service: bool,
}
struct JobData {
    view: JobView,
    answer: Option<String>,
}
pub struct Job {
    inner: Mutex<JobData>,
    pub cancelled: AtomicBool,
    /// The connection this job's steps and tunnel share, so sign-in happens once.
    mux: mux::Mux,
}
impl Job {
    /// An ssh command for one of this job's steps: it joins the job's master, or becomes it.
    fn command(&self, dial: &SshTarget, interactive: bool, keepalive: u32) -> Command {
        command_shared(
            dial,
            interactive,
            keepalive,
            self.mux.socket(dial).as_deref(),
        )
    }
    /// Ends the job's shared connection.
    pub fn close_connection(&self) {
        self.mux.close();
    }
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(JobData {
                view: JobView {
                    id: uuid::Uuid::new_v4().to_string(),
                    message: "Connecting to SSH and setting up bycoda Host…".into(),
                    flow: "reconnect",
                    step: "connect",
                    prompt: None,
                    done: false,
                    error: None,
                    machine: None,
                    enabled_background_service: false,
                },
                answer: None,
            }),
            cancelled: AtomicBool::new(false),
            mux: mux::Mux::new(),
        })
    }
    pub fn view(&self) -> JobView {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .view
            .clone()
    }
    #[cfg(test)]
    pub fn message(&self, text: &str) {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .view
            .message = text.into();
    }
    /// Sets the flow once, when the job starts.
    pub fn flow(&self, flow: &'static str) {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .view
            .flow = flow;
    }
    /// Moves to the next step; `text` is the English fallback for callers without step copy.
    pub fn step(&self, step: &'static str, text: &str) {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.view.step = step;
        inner.view.message = text.into();
    }
    pub fn background_service_enabled(&self) {
        self.inner
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .view
            .enabled_background_service = true;
    }
    pub fn complete(&self, action: impl FnOnce() -> Result<crate::remote::Machine, String>) {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        let result = if self.cancelled.load(Ordering::Relaxed) {
            Err("Connection cancelled".into())
        } else {
            action()
        };
        inner.view.done = true;
        inner.view.prompt = None;
        inner.answer = None;
        match result {
            Ok(machine) => {
                inner.view.message = if inner.view.enabled_background_service {
                    "Connected. This computer now stays reachable when bycoda is closed."
                } else {
                    "Connected"
                }
                .into();
                inner.view.machine = Some(machine);
            }
            Err(error) => inner.view.error = Some(error),
        }
    }
    pub fn cancel(&self) {
        let inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if !inner.view.done {
            self.cancelled.store(true, Ordering::Relaxed);
        }
    }
    pub fn answer(&self, id: &str, answer: String) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "SSH prompt is unavailable")?;
        let prompt = inner
            .view
            .prompt
            .as_ref()
            .filter(|p| p.id == id)
            .ok_or("This SSH prompt has expired")?;
        if answer.len() > 8192
            || answer.contains(['\n', '\r', '\0'])
            || (prompt.confirm && answer != "yes" && answer != "no")
        {
            return Err("Invalid SSH prompt response".into());
        }
        inner.answer = Some(answer);
        Ok(())
    }
    fn prompt(&self, message: String, confirm: bool) -> Option<String> {
        let deadline = Instant::now() + Duration::from_secs(120);
        {
            let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            inner.answer = None;
            inner.view.prompt = Some(Prompt {
                id: uuid::Uuid::new_v4().to_string(),
                message,
                confirm,
            });
        }
        loop {
            let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            if self.cancelled.load(Ordering::Relaxed)
                || Instant::now() >= deadline
                || inner.view.done
            {
                inner.view.prompt = None;
                inner.answer = None;
                return None;
            }
            if let Some(answer) = inner.answer.take() {
                inner.view.prompt = None;
                return Some(answer);
            }
            drop(inner);
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    pub fn askpass(self: &Arc<Self>) -> Result<Askpass, String> {
        let job = self.clone();
        Askpass::start(move |message, confirm| job.prompt(message, confirm))
    }
}

#[cfg(test)]
fn command(target: &SshTarget, interactive: bool) -> Command {
    command_with_keepalive(target, interactive, 15)
}

const DEFAULT_CONNECT_TIMEOUT_SECS: u64 = 15;

fn connect_timeout_secs_from(remaining: Duration) -> u64 {
    if remaining.is_zero() {
        return 1;
    }
    remaining
        .as_millis()
        .div_ceil(1000)
        .clamp(1, u128::from(DEFAULT_CONNECT_TIMEOUT_SECS)) as u64
}

fn connect_timeout_secs(deadline: Option<Instant>) -> u64 {
    deadline.map_or(DEFAULT_CONNECT_TIMEOUT_SECS, |end| {
        connect_timeout_secs_from(end.saturating_duration_since(Instant::now()))
    })
}

fn command_with_keepalive(target: &SshTarget, interactive: bool, keepalive: u32) -> Command {
    command_with_keepalive_and_timeout(target, interactive, keepalive, DEFAULT_CONNECT_TIMEOUT_SECS)
}

fn command_with_keepalive_and_timeout(
    target: &SshTarget,
    interactive: bool,
    keepalive: u32,
    connect_timeout_secs: u64,
) -> Command {
    command_shared_with_timeout(target, interactive, keepalive, connect_timeout_secs, None)
}

/// ssh uses the first value it gets for an option and command-line `-o` beats
/// `~/.ssh/config`, so these settings hold whatever the user's config says.
/// `keepalive` seconds, three missed replies in a row, end a link that went
/// quiet (sleeping machine, dropped network) instead of leaving ssh hanging.
/// `socket` is a setup job's private ControlMaster socket (see `mux`); without one the
/// command neither shares nor offers its connection.
fn command_shared(
    target: &SshTarget,
    interactive: bool,
    keepalive: u32,
    socket: Option<&std::path::Path>,
) -> Command {
    command_shared_with_timeout(
        target,
        interactive,
        keepalive,
        DEFAULT_CONNECT_TIMEOUT_SECS,
        socket,
    )
}

fn command_shared_with_timeout(
    target: &SshTarget,
    interactive: bool,
    keepalive: u32,
    connect_timeout_secs: u64,
    socket: Option<&std::path::Path>,
) -> Command {
    let mut command = Command::new("ssh");
    for option in mux::options(socket) {
        command.args(["-o", &option]);
    }
    let connect_timeout = format!("ConnectTimeout={connect_timeout_secs}");
    command.args([
        "-T",
        "-o",
        &connect_timeout,
        "-o",
        "ConnectionAttempts=1",
        "-o",
        &format!("ServerAliveInterval={keepalive}"),
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "ForwardAgent=no",
        "-o",
        "ForwardX11=no",
        "-o",
        "PermitLocalCommand=no",
        // A config RemoteCommand (say, attaching tmux) makes ssh refuse the app's own command.
        "-o",
        "RemoteCommand=none",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "StrictHostKeyChecking=ask",
        "-o",
        "NumberOfPasswordPrompts=3",
        "-o",
        "ForkAfterAuthentication=no",
    ]);
    command.args([
        "-o",
        if interactive {
            "BatchMode=no"
        } else {
            "BatchMode=yes"
        },
    ]);
    if let Some(port) = target.port {
        command.args(["-p", &port.to_string()]);
    }
    if let Some(identity) = &target.identity_file {
        command.args(["-o", "IdentitiesOnly=yes", "-i", identity]);
    }
    if let Some(alias) = &target.host_key_alias {
        command.args(["-o", &format!("HostKeyAlias={alias}")]);
    }
    // Untranslated messages: failures are classified by their wording.
    command
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::hide_window_console(&mut command);
    command
}

/// The newest bytes kept from one ssh pipe.
const CAPTURE_LIMIT: usize = 64 * 1024;
/// How long a finished or stopped ssh may still hold its pipes open before the
/// output read so far is used.
const CAPTURE_GRACE: Duration = Duration::from_secs(2);

/// One ssh pipe read in the background into a bounded shared buffer, so what has
/// arrived is available even while the pipe stays open.
struct Capture {
    bytes: Arc<Mutex<Vec<u8>>>,
    /// Signalled (or disconnected) once the pipe reached its end.
    ended: std::sync::mpsc::Receiver<()>,
}

/// Appends `chunk`, keeping only the newest `CAPTURE_LIMIT` bytes: the caller
/// parses the last line, and the last words of stderr name the failure.
fn append_capped(output: &mut Vec<u8>, chunk: &[u8]) {
    output.extend_from_slice(chunk);
    if output.len() > CAPTURE_LIMIT {
        let excess = output.len() - CAPTURE_LIMIT;
        output.drain(..excess);
    }
}

fn capture(mut reader: impl Read + Send + 'static) -> Capture {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let (ended_send, ended) = std::sync::mpsc::channel();
    let shared = bytes.clone();
    std::thread::spawn(move || {
        let mut buffer = [0; 4096];
        while let Ok(count) = reader.read(&mut buffer) {
            if count == 0 {
                break;
            }
            let mut output = shared.lock().unwrap_or_else(PoisonError::into_inner);
            append_capped(&mut output, &buffer[..count]);
        }
        let _ = ended_send.send(());
    });
    Capture { bytes, ended }
}

impl Capture {
    /// Waits for the pipe to end until `until`, then returns what was read. A
    /// grandchild can keep the pipe open after ssh is gone; the timeout then
    /// yields the output read so far instead of nothing.
    fn finish(&self, until: Instant) -> String {
        let _ = self
            .ended
            .recv_timeout(until.saturating_duration_since(Instant::now()));
        let bytes = self.bytes.lock().unwrap_or_else(PoisonError::into_inner);
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

/// The reason shown when ssh exits unsuccessfully. Only the credential-free,
/// bounded tail of stderr is used; stdout can hold the pairing token and is
/// never part of an error.
fn setup_failure(code: Option<i32>, errors: &str) -> String {
    let tail = stderr_tail(errors);
    if !tail.is_empty() {
        return format!("SSH setup failed: {tail}");
    }
    match code {
        Some(code) => format!(
            "SSH setup failed: ssh exited with code {code} and printed no error text that is safe to show."
        ),
        None => "SSH setup failed: ssh was stopped before it printed any error text that is safe to show.".into(),
    }
}

/// A timeout keeps what ssh had already said, filtered the same way, so the
/// user sees where the setup stalled.
fn timeout_failure(message: &str, errors: &str) -> String {
    let tail = stderr_tail(errors);
    if tail.is_empty() {
        message.to_string()
    } else {
        format!("{message}\n{tail}")
    }
}

/// Starts an ssh process the app owns. On Windows it joins the app's job, so it
/// cannot outlive a crashed app.
fn spawn_owned(command: &mut Command) -> std::io::Result<Child> {
    #[cfg(windows)]
    {
        crate::windows::spawn_managed(command)
    }
    #[cfg(not(windows))]
    {
        command.spawn()
    }
}

/// Ends an ssh process the app started: its process tree first, then the child.
fn stop(child: &mut Child) {
    crate::harness::terminate_all(&[child.id()]);
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostPlatform {
    Unix,
    Windows,
}

const PLATFORM_PROBE: &[&str] = &["echo", "BYCODA_PLATFORM", "$env:OS", "%OS%", "$OS"];
/// For a csh-family login shell; `sh` runs its quoted command line the same way everywhere.
const UNIX_PROBE: &[&str] = &["sh", "-c", "'echo BYCODA_PLATFORM unix'"];

fn parse_platform(output: &str) -> Result<HostPlatform, String> {
    let marker = output
        .rsplit_once("BYCODA_PLATFORM")
        .ok_or("Could not identify the remote shell. Use cmd.exe, PowerShell, or a Unix shell.")?
        .1;
    Ok(
        if marker
            .split_whitespace()
            .any(|word| word.eq_ignore_ascii_case("Windows_NT"))
        {
            HostPlatform::Windows
        } else {
            HostPlatform::Unix
        },
    )
}

pub fn detect_platform(
    target: &SshTarget,
    job: &Arc<Job>,
    askpass: &Askpass,
) -> Result<(HostPlatform, SshTarget), String> {
    job.step("connect", "Checking the machine…");
    detect_platform_from_dials(dial_order(target), job, |dial| {
        run_remote_command(
            dial,
            String::new(),
            job,
            askpass,
            job.command(dial, true, 15),
            PLATFORM_PROBE,
        )
        .or_else(|error| {
            if !csh_rejected_probe(&error) {
                return Err(error);
            }
            run_remote_command(
                dial,
                String::new(),
                job,
                askpass,
                job.command(dial, true, 15),
                UNIX_PROBE,
            )
        })
        .and_then(|output| parse_platform(&output))
    })
}

/// The cross-shell probe expands `$env:OS` and `$OS`, which csh and tcsh refuse to parse.
fn csh_rejected_probe(error: &str) -> bool {
    ["modifier", "Undefined variable", "Unknown variable"]
        .iter()
        .any(|text| error.contains(text))
}

/// One failed address keeps its own message; several are each named, so a
/// host-key refusal on the first is not hidden by the fallback's error.
fn dial_failures(mut failures: Vec<(String, String)>) -> String {
    if failures.len() == 1 {
        return failures.remove(0).1;
    }
    failures
        .iter()
        .map(|(target, error)| format!("{target}: {error}"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn detect_platform_from_dials(
    dials: Vec<SshTarget>,
    job: &Arc<Job>,
    mut probe: impl FnMut(&SshTarget) -> Result<HostPlatform, String>,
) -> Result<(HostPlatform, SshTarget), String> {
    let mut failures = Vec::new();
    for dial in dials {
        if job.cancelled.load(Ordering::Relaxed) {
            return Err("Connection cancelled".into());
        }
        match probe(&dial) {
            Ok(platform) => return Ok((platform, dial)),
            Err(error) => {
                if job.cancelled.load(Ordering::Relaxed) {
                    return Err(error);
                }
                failures.push((dial.target.clone(), error));
            }
        }
    }
    Err(dial_failures(failures))
}

fn powershell_encoded(script: &str) -> String {
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Keep the remote command below cmd.exe's length limit. The actual script is
/// read from UTF-8 stdin as a single block, rather than evaluated line by line.
fn powershell_reader() -> String {
    // Prefer this shell's built-in modules if the SSH environment inherited
    // PowerShell 7 module paths through an intermediate process.
    powershell_encoded("$env:PSModulePath = $PSHOME + '\\Modules;' + $env:PSModulePath; $ErrorActionPreference = 'Stop'; [Console]::InputEncoding = [Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); try { & ([ScriptBlock]::Create([Console]::In.ReadToEnd())) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }")
}

pub fn run_script(
    target: &SshTarget,
    platform: HostPlatform,
    script: String,
    job: &Arc<Job>,
    askpass: &Askpass,
) -> Result<String, String> {
    let dialed = dial_order(target).remove(0);
    let target = &dialed;
    if platform == HostPlatform::Windows {
        let encoded = powershell_reader();
        run_remote_command(
            target,
            script,
            job,
            askpass,
            job.command(target, true, 15),
            &[
                "powershell.exe",
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-EncodedCommand",
                &encoded,
            ],
        )
    } else {
        run_script_with_command(target, script, job, askpass, job.command(target, true, 15))
    }
}

fn run_script_with_command(
    target: &SshTarget,
    script: String,
    job: &Arc<Job>,
    askpass: &Askpass,
    command: Command,
) -> Result<String, String> {
    run_remote_command(target, script, job, askpass, command, &["sh", "-l", "-s"])
}

/// Whole-script limit for Host install and update over SSH. The downloads stop on stalls
/// instead of total time, so a slow but steady link needs room for the transfer.
const SCRIPT_DEADLINE: Duration = Duration::from_secs(900);

fn run_remote_command(
    target: &SshTarget,
    script: String,
    job: &Arc<Job>,
    askpass: &Askpass,
    mut command: Command,
    remote: &[&str],
) -> Result<String, String> {
    if job.cancelled.load(Ordering::Relaxed) {
        return Err("Connection cancelled".into());
    }
    askpass.configure(&mut command)?;
    command.args(["--", &target.target]).args(remote);
    let mut child =
        spawn_owned(&mut command).map_err(|e| format!("Could not start OpenSSH: {e}"))?;
    let pipes = match (child.stdout.take(), child.stderr.take(), child.stdin.take()) {
        (Some(stdout), Some(stderr), Some(stdin)) => (stdout, stderr, stdin),
        _ => {
            stop(&mut child);
            return Err("OpenSSH process pipes are unavailable".into());
        }
    };
    let stdout = capture(pipes.0);
    let stderr = capture(pipes.1);
    let mut stdin = pipes.2;
    // A script (install or update) downloads a package of tens of MB over the server's own link;
    // the probe, which sends no script, only has to answer.
    let budget = if script.is_empty() {
        Duration::from_secs(300)
    } else {
        SCRIPT_DEADLINE
    };
    // Detached on purpose: it ends once the child exits and its stdin closes.
    std::thread::spawn(move || stdin.write_all(script.as_bytes()));
    let deadline = Instant::now() + budget;
    let result = loop {
        if job.cancelled.load(Ordering::Relaxed) || Instant::now() >= deadline {
            stop(&mut child);
            break Err(if job.cancelled.load(Ordering::Relaxed) {
                "Connection cancelled"
            } else {
                "SSH setup timed out. Check the host's network connection and try again."
            }
            .to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(error) => {
                stop(&mut child);
                break Err(error.to_string());
            }
        }
    };
    // One shared grace for both pipes: a grandchild can keep them open after ssh
    // is gone, and the output read so far is used instead of waiting for EOF.
    let give_up = Instant::now() + CAPTURE_GRACE;
    let output = stdout.finish(give_up);
    let errors = stderr.finish(give_up);
    let status = match result {
        Ok(status) => status,
        Err(reason) if job.cancelled.load(Ordering::Relaxed) => return Err(reason),
        Err(reason) => return Err(timeout_failure(&reason, &errors)),
    };
    if !status.success() {
        return Err(setup_failure(status.code(), &errors));
    }
    Ok(output)
}

pub fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}
/// PowerShell also treats U+2018 to U+201B as single quotes, so each one is
/// doubled like the ASCII apostrophe to stay inside the literal.
fn powershell_quote(value: &str) -> String {
    let mut quoted = String::with_capacity(value.len() + 2);
    quoted.push('\'');
    for character in value.chars() {
        quoted.push(character);
        if matches!(
            character,
            '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}'
        ) {
            quoted.push(character);
        }
    }
    quoted.push('\'');
    quoted
}

pub fn bootstrap_script(platform: HostPlatform) -> String {
    let template = match platform {
        HostPlatform::Unix => include_str!("remote_bootstrap.sh"),
        HostPlatform::Windows => include_str!("remote_bootstrap.ps1"),
    };
    bootstrap_script_from_template(platform, template)
}

fn bootstrap_script_from_template(platform: HostPlatform, template: &str) -> String {
    let version = env!("CARGO_PKG_VERSION");
    // Independent host packages must be configured explicitly at build time.
    // Never install an upstream host into bycoda's isolated data/service paths.
    let url = option_env!("BYCODA_HOST_RELEASE_URL").unwrap_or("");
    match platform {
        // include_str! preserves checkout line endings, including Windows CRLF.
        HostPlatform::Unix => template
            .replace("\r\n", "\n")
            .replace("@@VERSION@@", &shell_quote(version))
            .replace("@@RELEASE@@", &shell_quote(url)),
        HostPlatform::Windows => template
            .replace("@@VERSION@@", &powershell_quote(version))
            .replace("@@RELEASE@@", &powershell_quote(url))
            .replace("@@ACL@@", include_str!("../../host/windows-acl.ps1")),
    }
}

pub fn upgrade_script(platform: HostPlatform, port: u16) -> String {
    let script = bootstrap_script(platform);
    match platform {
        HostPlatform::Unix => {
            format!("BYCODA_HOST_FORCE_UPGRADE=1\nBYCODA_HOST_SSH_UPGRADE=1\nBYCODA_HOST_PORT={port}\n{script}")
        }
        HostPlatform::Windows => format!(
            "$env:BYCODA_HOST_FORCE_UPGRADE = '1'\n$env:BYCODA_HOST_SSH_UPGRADE = '1'\n$env:BYCODA_HOST_PORT = '{port}'\n{script}"
        ),
    }
}

/// Asks the installed host which loopback port it listens on now.
pub fn connection_info_script(platform: HostPlatform) -> String {
    match platform {
        HostPlatform::Unix => "set -eu\n\"$HOME/.bycoda-host/bin/bycoda-host\" connection-info\n".into(),
        HostPlatform::Windows => "$ErrorActionPreference = 'Stop'\n$base = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.bycoda-host'\n$runtime = [IO.File]::ReadAllText((Join-Path $base 'runtime-path')).Trim()\n& (Join-Path $runtime 'node.exe') (Join-Path $runtime 'host.mjs') connection-info\nif ($LASTEXITCODE -ne 0) { throw 'The host is not running.' }\n".into(),
    }
}

/// `replaces_key`: the public key of the credential this computer already holds for the Host,
/// which the Host retires once the new one is saved and in use. A Host without `--replaces-key`
/// ignores the flag and only issues the new credential.
pub fn pairing_script(
    platform: HostPlatform,
    name: &str,
    proof_key: &str,
    replaces_key: Option<&str>,
) -> String {
    match platform {
        HostPlatform::Unix => {
            let replaces = replaces_key
                .map(|key| format!(" --replaces-key {}", shell_quote(key)))
                .unwrap_or_default();
            format!("set -eu\n\"$HOME/.bycoda-host/bin/bycoda-host\" pair --name {} --proof-key {}{replaces} --json\n", shell_quote(name), shell_quote(proof_key))
        }
        HostPlatform::Windows => {
            let replaces = replaces_key
                .map(|key| format!(" --replaces-key {}", powershell_quote(key)))
                .unwrap_or_default();
            format!("$ErrorActionPreference = 'Stop'\n$base = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.bycoda-host'\n$runtime = [IO.File]::ReadAllText((Join-Path $base 'runtime-path')).Trim()\n& (Join-Path $runtime 'node.exe') (Join-Path $runtime 'host.mjs') pair --name {} --proof-key {}{replaces} --json\nif ($LASTEXITCODE -ne 0) {{ throw 'Host pairing failed.' }}\n", powershell_quote(name), powershell_quote(proof_key))
        }
    }
}

/// Seconds between ssh's keepalive probes on a tunnel; three unanswered probes
/// end the link, so a silent network is noticed in about 45 seconds. A shorter
/// window drops the tunnel in every short sleep and wake cycle of a laptop.
const TUNNEL_KEEPALIVE_SECS: u32 = 15;
/// How often a tunnel's ssh process is checked for having exited. Keepalives
/// take ~45 s to notice a dead link anyway; 1 s keeps idle tunnels cheap.
const WATCH_INTERVAL: Duration = Duration::from_secs(1);
const RECONNECT_BUDGET: Duration = Duration::from_secs(20);
const RECONNECT_PROBE_BUDGET: Duration = Duration::from_secs(5);

/// Only resolve addresses and check TCP while the direct proof runs. Login
/// still belongs exclusively to the tunnel slot, after direct routes fail.
pub(crate) struct PendingOrder {
    deadline: Instant,
    result: std::sync::mpsc::Receiver<Vec<(SshTarget, Option<bool>)>>,
}

pub(crate) fn prepare_order(target: &SshTarget, attempt: uuid::Uuid) -> PendingOrder {
    let started = Instant::now();
    let deadline = started + RECONNECT_PROBE_BUDGET;
    let target = target.clone();
    let (sender, result) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let dials = reconnect_order::order(&target, deadline);
        let answered = dials.iter().any(|(_, result)| *result == Some(true));
        log::debug!(
            "remote probe {attempt} ssh address checks answered={answered} {}ms",
            started.elapsed().as_millis()
        );
        let _ = sender.send(dials);
    });
    PendingOrder { deadline, result }
}
/// How long a machine's first failed dial is remembered. Each further failure
/// of the same address doubles it, up to `FAILURE_COOLDOWN_MAX`.
const FAILURE_COOLDOWN: Duration = Duration::from_secs(10);
const FAILURE_COOLDOWN_MAX: Duration = Duration::from_secs(300);
const SSH_TIMEOUT: &str = "SSH timed out connecting to the machine.";

fn remaining(deadline: Option<Instant>, limit: Duration) -> Duration {
    deadline.map_or(limit, |end| {
        limit.min(end.saturating_duration_since(Instant::now()))
    })
}

/// A tunnel whose ssh process ended without the app closing it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelExit {
    pub environment_id: String,
    /// `None` when ssh was killed by a signal.
    pub exit_code: Option<i32>,
    /// The last lines ssh printed, without anything secret.
    pub stderr: String,
}
pub type ExitSink = Arc<dyn Fn(TunnelExit) + Send + Sync>;

/// The last few lines of ssh's stderr, bounded and free of control characters
/// and of anything that looks like a credential.
fn stderr_tail(text: &str) -> String {
    let lines: Vec<String> = text
        .lines()
        .map(|line| {
            line.chars()
                .filter(|c| !c.is_control())
                .take(200)
                .collect::<String>()
                .trim()
                .to_string()
        })
        .filter(|line| {
            let lower = line.to_ascii_lowercase();
            !line.is_empty()
                && !["bearer ", "token=", "password=", "passphrase="]
                    .iter()
                    .any(|secret| lower.contains(secret))
        })
        .collect();
    lines[lines.len().saturating_sub(5)..].join("\n")
}

/// The log line for a tunnel whose ssh ended by itself. `tail` is already
/// filtered by `stderr_tail`, so nothing secret reaches the log.
fn exit_log_line(code: Option<i32>, tail: &str) -> String {
    let code = code.map_or_else(
        || "killed by a signal".into(),
        |code| format!("code {code}"),
    );
    let said = if tail.is_empty() {
        "it printed nothing".to_string()
    } else {
        tail.lines().collect::<Vec<_>>().join(" | ")
    };
    format!("ssh tunnel: ssh exited on its own ({code}): {said}")
}

/// Appends ssh's stderr, keeping only its newest 8 KB so the last words survive.
fn append_stderr_tail(errors: &mut String, chunk: &[u8]) {
    errors.push_str(&String::from_utf8_lossy(chunk));
    if errors.len() > 8192 {
        let mut cut = errors.len() - 8192;
        while !errors.is_char_boundary(cut) {
            cut += 1;
        }
        errors.drain(..cut);
    }
}

/// How many of the remaining dials (the next one first) share the time that is
/// left. An address known to answer shares only with others that do.
fn dials_sharing_budget(answers: &[Option<bool>]) -> u32 {
    let known = answers.first() == Some(&Some(true));
    answers
        .iter()
        .filter(|answer| !known || **answer == Some(true))
        .count()
        .max(1) as u32
}

/// ssh's complaint about the forwarded port: the tunnel works, but nothing
/// listens on the machine's host port.
fn host_refused(stderr: &str) -> bool {
    stderr.lines().any(|line| {
        line.contains("open failed: connect failed")
            && line.to_ascii_lowercase().contains("refused")
    })
}

pub(crate) const FORWARDING_PROHIBITED: &str = "The SSH server does not allow port forwarding (AllowTcpForwarding). Ask its administrator to enable it for this user, then try again.";

/// ssh's report that the server's policy (`AllowTcpForwarding no`) refused the forward.
fn forwarding_prohibited(stderr: &str) -> bool {
    stderr
        .lines()
        .any(|line| line.contains("open failed") && line.contains("administratively prohibited"))
}

/// `(host, port)` that `ssh -G` resolved for a target, or `None` when the
/// connection goes through a proxy, where that address is not the one dialled.
fn parse_ssh_config_dump(output: &str) -> Option<(String, u16)> {
    let (mut host, mut port) = (None, None);
    for line in output.lines() {
        let Some((key, value)) = line.split_once(' ') else {
            continue;
        };
        let value = value.trim();
        match key {
            "hostname" => host = Some(value.to_string()),
            "port" => port = value.parse().ok(),
            "proxycommand" | "proxyjump" if !value.eq_ignore_ascii_case("none") => return None,
            _ => {}
        }
    }
    Some((host?, port?))
}

/// Whether the SSH server's own address accepts a TCP connection: a check
/// that does not depend on ssh's wording. `None` when the address is unknown.
/// Reads the user's config through `ssh -G`, which never connects.
pub(crate) fn ssh_server_reachable(target: &SshTarget) -> Option<bool> {
    ssh_server_reachable_until(target, None)
}

fn ssh_server_reachable_until(target: &SshTarget, deadline: Option<Instant>) -> Option<bool> {
    ssh_server_reachable_from_dump(&ssh_config_dump_until(target, deadline)?, deadline)
}

fn ssh_server_reachable_from_dump(dump: &str, deadline: Option<Instant>) -> Option<bool> {
    let (host, port) = parse_ssh_config_dump(dump)?;
    tcp_reachable(&host, port, Duration::from_secs(3), deadline)
}

/// `ssh -G` for a target: the settings ssh would use, without connecting.
/// Capped at 10 seconds on Windows (cold first-launch Defender scan) / 5 seconds
/// elsewhere and 64 KiB, since a `Match exec` line can hang.
pub(crate) fn ssh_config_dump(target: &SshTarget) -> Option<String> {
    ssh_config_dump_until(target, None)
}

fn ssh_config_dump_until(target: &SshTarget, deadline: Option<Instant>) -> Option<String> {
    #[cfg(windows)]
    const DEFAULT_CONFIG_TIMEOUT: Duration = Duration::from_secs(10);
    #[cfg(not(windows))]
    const DEFAULT_CONFIG_TIMEOUT: Duration = Duration::from_secs(5);
    let config_budget = remaining(deadline, DEFAULT_CONFIG_TIMEOUT);
    if config_budget.is_zero() {
        return None;
    }
    let config_deadline = Instant::now() + config_budget;
    let mut command = Command::new("ssh");
    command.arg("-G");
    if let Some(port) = target.port {
        command.args(["-p", &port.to_string()]);
    }
    command
        .args(["--", &target.target])
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::hide_window_console(&mut command);
    let mut child = spawn_owned(&mut command).ok()?;
    let Some(mut stdout) = child.stdout.take() else {
        stop(&mut child);
        return None;
    };
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut output = Vec::new();
        let _ = (&mut stdout).take(64 * 1024).read_to_end(&mut output);
        let _ = send.send(output);
    });
    let succeeded = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < config_deadline => {
                std::thread::sleep(remaining(Some(config_deadline), Duration::from_millis(20)));
            }
            _ => break false,
        }
    };
    if !succeeded {
        stop(&mut child);
        return None;
    }
    let output = receive
        .recv_timeout(remaining(deadline, Duration::from_secs(2)))
        .ok()?;
    let dump = String::from_utf8_lossy(&output).into_owned();
    config_cache::remember(target, &dump);
    Some(dump)
}

/// The host name or address ssh last resolved this one to, without asking again.
pub(crate) fn last_resolved_host(target: &SshTarget) -> Option<String> {
    parse_ssh_config_dump(&config_cache::last(target)?).map(|(host, _)| host)
}

/// Whether `host:port` accepts a TCP connection within `timeout` per address.
/// Name lookup runs on a worker that is abandoned after 3 seconds, since a
/// broken resolver can hang it.
fn tcp_reachable(
    host: &str,
    port: u16,
    timeout: Duration,
    deadline: Option<Instant>,
) -> Option<bool> {
    let resolver_budget = remaining(deadline, Duration::from_secs(3));
    if resolver_budget.is_zero() {
        return None;
    }
    let (send, receive) = std::sync::mpsc::channel();
    let host = host.to_string();
    std::thread::spawn(move || {
        use std::net::ToSocketAddrs;
        let addresses = (host.as_str(), port)
            .to_socket_addrs()
            .map(|addresses| addresses.take(8).collect::<Vec<_>>());
        let _ = send.send(addresses);
    });
    let addresses = match receive.recv_timeout(resolver_budget) {
        Ok(Ok(addresses)) => addresses,
        Err(_) if deadline.is_some() => return None,
        _ => return Some(false),
    };
    for addr in addresses {
        let budget = remaining(deadline, timeout);
        if budget.is_zero() {
            return None;
        }
        if TcpStream::connect_timeout(&addr, budget).is_ok() {
            return Some(true);
        }
    }
    if deadline.is_some_and(|end| Instant::now() >= end) {
        return None;
    }
    Some(false)
}

/// OpenSSH stderr lines that already prove the TCP/DNS connection failed before
/// authentication, so a second `ssh -G` + TCP reachability probe would only add wait.
fn stderr_implies_unreachable(stderr: &str) -> Option<bool> {
    let lower = stderr.to_ascii_lowercase();
    const UNREACHABLE: &[&str] = &[
        "connection timed out",
        "operation timed out",
        "connection refused",
        "could not resolve hostname",
        "no route to host",
        "network is unreachable",
        "host is down",
        "no address associated with hostname",
        "temporary failure in name resolution",
        "nodename nor servname provided",
        "name or service not known",
        "no such host is known",
    ];
    UNREACHABLE
        .iter()
        .any(|phrase| lower.contains(phrase))
        .then_some(false)
}

fn resolve_exit_255_reachability(
    stderr: &str,
    known_reachable: Option<bool>,
    reconnect_deadline: Option<Instant>,
    probe: impl FnOnce(Option<Instant>) -> Option<bool>,
) -> Option<bool> {
    stderr_implies_unreachable(stderr)
        .or(known_reachable)
        .or_else(|| {
            if reconnect_deadline.is_some_and(|end| Instant::now() >= end) {
                None
            } else {
                probe(reconnect_deadline)
            }
        })
}

/// What the renderer reads to classify a failed start: ssh's exit status and
/// whether the server's port answered, next to ssh's own words.
fn failure_tag(exit: Option<i32>, reachable: Option<bool>) -> String {
    let mut parts = Vec::new();
    if let Some(code) = exit {
        parts.push(format!("exit {code}"));
    }
    match reachable {
        Some(true) => parts.push("host reachable".into()),
        Some(false) => parts.push("host unreachable".into()),
        None => {}
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!(" ({})", parts.join(", "))
    }
}

/// Gives ssh's last words time to arrive after it exits.
fn wait_for_stderr(done: &AtomicBool) {
    wait_for_stderr_until(done, Instant::now() + Duration::from_millis(500));
}

fn wait_for_stderr_until(done: &AtomicBool, deadline: Instant) {
    while !done.load(Ordering::SeqCst) && Instant::now() < deadline {
        std::thread::sleep(remaining(Some(deadline), Duration::from_millis(20)));
    }
}

pub struct Tunnel {
    child: Arc<Mutex<Child>>,
    pub port: u16,
    stderr: Arc<Mutex<String>>,
    /// Set once ssh's stderr has been read to its end.
    stderr_done: Arc<AtomicBool>,
    /// Set when the app closes the tunnel on purpose, or when its unexpected
    /// exit has been reported: either way nothing more is reported.
    settled: Arc<AtomicBool>,
    /// Where this tunnel leads, so one started for an address the machine no
    /// longer has is never reused. `None` for a tunnel adopted without it.
    target: Option<SshTarget>,
    /// The address ssh actually dialed, one of the target's `candidates`.
    dialed: Option<SshTarget>,
    started: Instant,
    /// When the watcher last saw the computer wake from sleep.
    woke: Arc<Mutex<Option<Instant>>>,
}
impl Drop for Tunnel {
    fn drop(&mut self) {
        let mut child = self.child();
        // Only a tunnel still running is closed on purpose. One whose ssh already
        // exited is left for the watcher, which reports that exit.
        if matches!(child.try_wait(), Ok(None)) {
            self.settled.store(true, Ordering::SeqCst);
        }
        stop(&mut child);
    }
}
impl Tunnel {
    fn child(&self) -> std::sync::MutexGuard<'_, Child> {
        self.child.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn alive(&self) -> bool {
        matches!(self.child().try_wait(), Ok(None))
    }
    /// After a request through this tunnel failed: the SSH server's refusal to forward,
    /// if ssh reported one. ssh keeps running and writes the reason as it closes the
    /// socket, so this waits briefly for it.
    pub fn forwarding_refusal(&self) -> Option<&'static str> {
        let deadline = Instant::now() + Duration::from_millis(500);
        loop {
            if forwarding_prohibited(&self.stderr.lock().unwrap_or_else(PoisonError::into_inner)) {
                return Some(FORWARDING_PROHIBITED);
            }
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    /// Takes over a running ssh and collects what it prints to stderr.
    fn adopt(mut child: Child, port: u16) -> Self {
        let stderr = Arc::new(Mutex::new(String::new()));
        let stderr_done = Arc::new(AtomicBool::new(false));
        if let Some(mut reader) = child.stderr.take() {
            let (errors, done) = (stderr.clone(), stderr_done.clone());
            std::thread::spawn(move || {
                let mut buffer = [0; 2048];
                while let Ok(count) = reader.read(&mut buffer) {
                    if count == 0 {
                        break;
                    }
                    let mut errors = errors.lock().unwrap_or_else(PoisonError::into_inner);
                    append_stderr_tail(&mut errors, &buffer[..count]);
                }
                done.store(true, Ordering::SeqCst);
            });
        } else {
            stderr_done.store(true, Ordering::SeqCst);
        }
        Self {
            child: Arc::new(Mutex::new(child)),
            port,
            stderr,
            stderr_done,
            settled: Arc::new(AtomicBool::new(false)),
            target: None,
            dialed: None,
            started: Instant::now(),
            woke: Arc::new(Mutex::new(None)),
        }
    }
    fn recently_woke(&self) -> bool {
        self.woke
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some_and(|at| at.elapsed() < tunnel_probe::WAKE_GRACE)
    }
    /// Reports through `sink`, once, if ssh exits on its own. A tunnel dropped
    /// by the app (disconnect, quit, replacement) is never reported. The thread
    /// ends with the tunnel.
    fn watch(&self, environment_id: String, sink: ExitSink) {
        let (child, stderr) = (self.child.clone(), self.stderr.clone());
        let (stderr_done, settled) = (self.stderr_done.clone(), self.settled.clone());
        let woke = self.woke.clone();
        std::thread::spawn(move || {
            let mut clock = tunnel_probe::WakeClock::new(WATCH_INTERVAL);
            loop {
                if settled.load(Ordering::SeqCst) {
                    return;
                }
                // A tick far later than scheduled is a sleep, not a silent link: ssh's
                // own keepalive clock is not charged for it, and a request that fails
                // right after probes the tunnel for longer before giving up on it.
                if let Some(gap) = clock.tick() {
                    *woke.lock().unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
                    log::info!("ssh tunnel: wake detected after {}s", gap.as_secs());
                }
                let status = child
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .try_wait();
                match status {
                    Ok(None) => std::thread::sleep(WATCH_INTERVAL),
                    Ok(Some(status)) => {
                        wait_for_stderr(&stderr_done);
                        if !settled.swap(true, Ordering::SeqCst) {
                            let tail =
                                stderr_tail(&stderr.lock().unwrap_or_else(PoisonError::into_inner));
                            log::warn!("{}", exit_log_line(status.code(), &tail));
                            sink(TunnelExit {
                                environment_id,
                                exit_code: status.code(),
                                stderr: tail,
                            });
                        }
                        return;
                    }
                    Err(_) => return,
                }
            }
        });
    }
    /// The machine's saved target changed while this tunnel stays the way in
    /// (an address added as its other one): keep it instead of restarting.
    pub fn retarget(&mut self, target: SshTarget) {
        self.target = Some(target);
    }

    /// Tries each of the machine's addresses in turn; the tunnel remembers
    /// the machine's target as saved, whichever address carried it.
    pub fn start(
        target: &SshTarget,
        job: Option<&Arc<Job>>,
        askpass: Option<&Askpass>,
    ) -> Result<Self, String> {
        Self::start_dials(target, job, dial_order(target), None, |dial| {
            Self::start_with_command(
                dial,
                job,
                askpass,
                // shortcut: the tunnel signs in on its own instead of riding the job's master,
                // because a `-N -L` mux client hands its forward to the detached master and
                // the tunnel's process tracking would lose it; upgrade by making the tunnel
                // the job's first connection or by managing the forward with `ssh -O forward`.
                command_with_keepalive(dial, askpass.is_some(), TUNNEL_KEEPALIVE_SECS),
                None,
            )
        })
    }

    fn reconnect(
        target: &SshTarget,
        deadline: Instant,
        pending: Option<PendingOrder>,
    ) -> Result<Self, String> {
        let probe_deadline = deadline.min(Instant::now() + RECONNECT_PROBE_BUDGET);
        let dials = pending
            .and_then(|pending| {
                let wait = pending
                    .deadline
                    .min(probe_deadline)
                    .checked_duration_since(Instant::now())?;
                let dials = pending.result.recv_timeout(wait).ok()?;
                // An address may have been disabled while direct proof was in progress.
                let allowed = crate::remote_routes::arrange(target, raw_candidates(target));
                dials
                    .iter()
                    .all(|(dial, _)| allowed.iter().any(|current| current.target == dial.target))
                    .then_some(dials)
            })
            .unwrap_or_else(|| reconnect_order::order(target, probe_deadline));
        let answers: Vec<Option<bool>> = dials.iter().map(|(_, known)| *known).collect();
        let mut index = 0usize;
        Self::start_dials_with_reachability(target, None, dials, Some(deadline), |dial, known| {
            let left = dials_sharing_budget(&answers[index..]);
            index += 1;
            let now = Instant::now();
            let remaining_budget = deadline.saturating_duration_since(now);
            let slice_deadline = if left > 1 {
                let share = (remaining_budget / left).max(Duration::from_secs(4));
                (now + share).min(deadline)
            } else {
                deadline
            };
            Self::start_with_command_probed(
                dial,
                None,
                None,
                command_with_keepalive_and_timeout(
                    dial,
                    false,
                    TUNNEL_KEEPALIVE_SECS,
                    connect_timeout_secs(Some(slice_deadline)),
                ),
                Some(slice_deadline),
                known,
            )
            .inspect_err(|_| config_cache::forget([dial, target]))
        })
    }

    fn start_dials(
        target: &SshTarget,
        job: Option<&Arc<Job>>,
        dials: Vec<SshTarget>,
        deadline: Option<Instant>,
        mut start: impl FnMut(&SshTarget) -> Result<Self, String>,
    ) -> Result<Self, String> {
        let dials = dials.into_iter().map(|dial| (dial, None)).collect();
        Self::start_dials_with_reachability(target, job, dials, deadline, |dial, _| start(dial))
    }

    fn start_dials_with_reachability(
        target: &SshTarget,
        job: Option<&Arc<Job>>,
        dials: Vec<(SshTarget, Option<bool>)>,
        deadline: Option<Instant>,
        mut start: impl FnMut(&SshTarget, Option<bool>) -> Result<Self, String>,
    ) -> Result<Self, String> {
        let mut failures = Vec::new();
        for (dial, known_reachable) in dials {
            if deadline.is_some_and(|end| Instant::now() >= end) {
                break;
            }
            match start(&dial, known_reachable) {
                Ok(mut tunnel) => {
                    tunnel.target = Some(target.clone());
                    tunnel.dialed = Some(dial);
                    return Ok(tunnel);
                }
                Err(error) => {
                    if job.is_some_and(|j| j.cancelled.load(Ordering::Relaxed)) {
                        return Err(error);
                    }
                    failures.push((dial.target.clone(), error));
                }
            }
        }
        if failures.is_empty() {
            return Err(SSH_TIMEOUT.into());
        }
        Err(dial_failures(failures))
    }

    /// A quiet tunnel over one address of `saved`, as a better way in than the
    /// running one. Never prompts: a route that needs a password is no better.
    pub(crate) fn start_route(dial: &SshTarget, saved: &SshTarget) -> Result<Self, String> {
        let mut tunnel = Self::start_with_command(
            dial,
            None,
            None,
            command_with_keepalive(dial, false, TUNNEL_KEEPALIVE_SECS),
            None,
        )?;
        tunnel.target = Some(saved.clone());
        tunnel.dialed = Some(dial.clone());
        Ok(tunnel)
    }

    fn start_with_command(
        target: &SshTarget,
        job: Option<&Arc<Job>>,
        askpass: Option<&Askpass>,
        command: Command,
        reconnect_deadline: Option<Instant>,
    ) -> Result<Self, String> {
        Self::start_with_command_probed(target, job, askpass, command, reconnect_deadline, None)
    }

    fn start_with_command_probed(
        target: &SshTarget,
        job: Option<&Arc<Job>>,
        askpass: Option<&Askpass>,
        mut command: Command,
        reconnect_deadline: Option<Instant>,
        known_reachable: Option<bool>,
    ) -> Result<Self, String> {
        if reconnect_deadline.is_some_and(|end| Instant::now() >= end) {
            return Err(SSH_TIMEOUT.into());
        }
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        if let Some(askpass) = askpass {
            askpass.configure(&mut command)?;
        }
        command.args([
            "-N",
            "-L",
            &format!("127.0.0.1:{port}:127.0.0.1:{}", target.remote_port),
            "--",
            &target.target,
        ]);
        command.stdin(Stdio::null()).stdout(Stdio::null());
        drop(listener);
        let child =
            spawn_owned(&mut command).map_err(|e| format!("Could not start OpenSSH: {e}"))?;
        let pid = child.id();
        let mut tunnel = Self::adopt(child, port);
        tunnel.target = Some(target.clone());
        let attempt_deadline =
            Instant::now() + Duration::from_secs(if job.is_some() { 150 } else { 20 });
        let deadline = reconnect_deadline.map_or(attempt_deadline, |end| end.min(attempt_deadline));
        loop {
            if job.is_some_and(|j| j.cancelled.load(Ordering::Relaxed)) {
                return Err("Connection cancelled".into());
            }
            if Instant::now() >= deadline {
                return Err(SSH_TIMEOUT.into());
            }
            if !tunnel.alive() {
                let exit = tunnel
                    .child()
                    .try_wait()
                    .ok()
                    .flatten()
                    .and_then(|status| status.code());
                let stderr_wait = remaining(reconnect_deadline, Duration::from_millis(500))
                    .max(Duration::from_millis(100));
                wait_for_stderr_until(&tunnel.stderr_done, Instant::now() + stderr_wait);
                // Same credential filter and bounds as the exit report, so this
                // text is safe for every transport that surfaces it.
                let stderr =
                    stderr_tail(&tunnel.stderr.lock().unwrap_or_else(PoisonError::into_inner));
                // Exit 255 is ssh's own failure; whether the server answers on
                // its port tells a dead network from a refused sign-in. Skip the
                // extra `ssh -G` + TCP probe when stderr or an earlier dial probe
                // already answers it, or when the reconnect budget is exhausted.
                let reachable = if exit == Some(255) {
                    resolve_exit_255_reachability(
                        &stderr,
                        known_reachable,
                        reconnect_deadline,
                        |deadline| ssh_server_reachable_until(target, deadline),
                    )
                } else {
                    None
                };
                return Err(format!(
                    "SSH connection failed{}: {}. Open Settings → Machines and reconnect to check access.",
                    failure_tag(exit, reachable),
                    stderr
                ));
            }
            let poll = remaining(Some(deadline), Duration::from_millis(100));
            if !poll.is_zero()
                && TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), poll).is_ok()
            {
                // A connect shows that something answers the port, not that ssh does:
                // another process may have bound it first. Only ssh's own listener
                // opens the tunnel; any other owner fails closed.
                let owned = match listener_owner::listener_owners(port)? {
                    Some(owners) => listener_owner::ssh_owns_port(&owners, pid)?,
                    // This platform cannot list listeners; ssh's own exit status decides.
                    None => true,
                };
                if !owned {
                    std::thread::sleep(remaining(Some(deadline), Duration::from_millis(100)));
                    continue;
                }
                if Instant::now() < deadline && tunnel.alive() {
                    log::info!("ssh tunnel: opened on local port {port}");
                    return Ok(tunnel);
                }
                continue;
            }
            std::thread::sleep(remaining(Some(deadline), Duration::from_millis(100)));
        }
    }
}

#[derive(Default)]
struct Slot {
    network_epoch: u64,
    tunnel: Option<Tunnel>,
    connecting: bool,
    failure: Option<(Instant, String)>,
    /// Failed dials in a row for `failed_target`; sets `failure_cooldown`.
    failures: u32,
    /// The jittered cooldown of the remembered failure, drawn once when it is
    /// recorded so repeated checks agree on when the next dial is due.
    cooldown: Duration,
    /// The address the remembered failures dialed. Another address, such as an
    /// edited host or identity file, is a new machine route and starts over.
    failed_target: Option<SshTarget>,
    generation: u64,
    probing_generation: Option<u64>,
    environment_id: String,
}
impl Slot {
    /// Forgets the failure memo and its backoff: the next request dials at once.
    fn clear_failure(&mut self) {
        self.failure = None;
        self.failures = 0;
        self.failed_target = None;
        self.cooldown = Duration::ZERO;
    }
}

/// How long a failed dial is answered from memory: 10 s, doubling with every
/// further failure, never more than five minutes. `jitter` (0 to 1) picks a
/// point between half of that ceiling and all of it, so machines that failed
/// together do not redial in the same second.
fn failure_cooldown(failures: u32, jitter: f64) -> Duration {
    let ceiling = FAILURE_COOLDOWN
        .saturating_mul(1u32 << failures.saturating_sub(1).min(8))
        .min(FAILURE_COOLDOWN_MAX);
    ceiling / 2 + ceiling.mul_f64(jitter.clamp(0.0, 1.0) / 2.0)
}

fn jitter() -> f64 {
    uuid::Uuid::new_v4().as_u128() as f64 / u128::MAX as f64
}

/// A running tunnel that dialed a later address than its machine prefers.
pub(crate) struct LaterRoute {
    pub id: String,
    pub saved: SshTarget,
    /// The preferred addresses ahead of the one in use, best first.
    pub better: Vec<SshTarget>,
    slot: Arc<Mutex<Slot>>,
    generation: u64,
}

pub struct TunnelLease {
    pub endpoint: String,
    slot: Arc<Mutex<Slot>>,
    generation: u64,
}

/// A machine's old tunnel, taken out of the registry with its ssh still
/// running. Stopping ssh can wait seconds (`taskkill /T /F`, then `wait`), so a
/// caller holding the connection-store lock keeps this value, releases the lock
/// and only then drops it: dropping ends the process on purpose, so nothing
/// reports it as a dropped link.
///
/// The process is detached from the exact slot that owned it. A replacement
/// registered under the same machine id lives in another slot and is never
/// touched, and a lease still pinned to the old slot cannot keep ssh alive.
pub struct RetiredTunnel {
    /// The removed slot, kept only while its lock was busy at detach time.
    slot: Option<Arc<Mutex<Slot>>>,
    tunnel: Option<Tunnel>,
}
impl RetiredTunnel {
    /// Takes the tunnel now if nobody holds its slot; never waits.
    fn detach(slot: Option<Arc<Mutex<Slot>>>) -> Self {
        let mut retired = Self { slot, tunnel: None };
        retired.claim(false);
        retired
    }
    /// Moves the tunnel out of the removed slot and moves the slot's generation
    /// on, so no lease pinned to it is current. With `wait` off a busy slot is
    /// left for the drop, which runs off the caller's locks.
    fn claim(&mut self, wait: bool) {
        let Some(slot) = self.slot.as_ref() else {
            return;
        };
        let mut current = if wait {
            slot.lock().unwrap_or_else(PoisonError::into_inner)
        } else {
            match slot.try_lock() {
                Ok(guard) => guard,
                Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
                Err(TryLockError::WouldBlock) => return,
            }
        };
        current.generation = current.generation.wrapping_add(1);
        current.clear_failure();
        let tunnel = current.tunnel.take();
        drop(current);
        self.slot = None;
        // A tunnel closed on purpose is never reported, even if ssh exits before
        // the caller gets to drop this. One whose ssh already exited is left for
        // the watcher, as `Tunnel::drop` does.
        if let Some(tunnel) = &tunnel {
            if tunnel.alive() {
                tunnel.settled.store(true, Ordering::SeqCst);
            }
        }
        self.tunnel = tunnel;
    }
}
impl Drop for RetiredTunnel {
    fn drop(&mut self) {
        // May wait for a slot holder, so it runs only where nothing else waits.
        self.claim(true);
        // `self.tunnel` drops after this and stops ssh.
    }
}

/// Each machine has its own reconnect attempt. Requests never queue behind its
/// SSH process, and other machines can connect independently.
#[derive(Default)]
pub struct Tunnels {
    slots: Mutex<HashMap<String, Arc<Mutex<Slot>>>>,
    /// Told when a tunnel's ssh exits by itself; unset in tests that do not care.
    exit_sink: Mutex<Option<ExitSink>>,
}
impl Tunnels {
    /// A retained lease is not authority after its registry slot is replaced.
    /// Release both locks before performing any RPC or browser socket IO.
    pub(crate) fn is_current(&self, id: &str, lease: &TunnelLease) -> bool {
        let Some(slot) = self.slots().get(id).cloned() else {
            return false;
        };
        if !Arc::ptr_eq(&slot, &lease.slot) {
            return false;
        }
        // A caller holding the slot may be changing which lease is current.
        let Ok(current) = slot.try_lock() else {
            return false;
        };
        current.generation == lease.generation && current.tunnel.as_ref().is_some_and(Tunnel::alive)
    }
    /// For a long-lived holder that polls its lease (a mounted folder gateway): true only
    /// when the slot is known to be removed, replaced, re-dialled or dead. A slot another
    /// caller holds right now (every Host RPC takes it) reads as unchanged, so ordinary
    /// contention never ends the holder; the next poll sees a real replacement.
    pub(crate) fn is_replaced(&self, id: &str, lease: &TunnelLease) -> bool {
        let Some(slot) = self.slots().get(id).cloned() else {
            return true;
        };
        if !Arc::ptr_eq(&slot, &lease.slot) {
            return true;
        }
        let current = match slot.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(TryLockError::WouldBlock) => return false,
        };
        current.generation != lease.generation
            || !current.tunnel.as_ref().is_some_and(Tunnel::alive)
    }
    fn slots(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Mutex<Slot>>>> {
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
    }
    pub fn set_exit_sink(&self, sink: ExitSink) {
        *self
            .exit_sink
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(sink);
    }
    fn watch(&self, environment_id: &str, tunnel: &Tunnel) {
        let sink = self
            .exit_sink
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(sink) = sink {
            tunnel.watch(environment_id.into(), sink);
        }
    }
    /// Registers `tunnel` as the machine's only one. The tunnel it replaces is
    /// returned, still running: drop it after releasing the store lock.
    pub fn insert(&self, id: String, environment_id: &str, tunnel: Tunnel) -> RetiredTunnel {
        self.watch(environment_id, &tunnel);
        // A fresh slot never waits for a reconnect in progress; that attempt's
        // tunnel is dropped with the replaced slot.
        let slot = Slot {
            network_epoch: 0,
            tunnel: Some(tunnel),
            connecting: false,
            failure: None,
            failures: 0,
            cooldown: Duration::ZERO,
            failed_target: None,
            generation: 1,
            probing_generation: None,
            environment_id: environment_id.into(),
        };
        let old = self.slots().insert(id, Arc::new(Mutex::new(slot)));
        RetiredTunnel::detach(old)
    }
    /// Takes the machine's tunnel out of the registry and returns it, still
    /// running, for the caller to drop after it releases its locks. Nothing
    /// here waits on ssh or on a slot holder.
    pub fn detach(&self, id: &str) -> RetiredTunnel {
        let old = self.slots().remove(id);
        RetiredTunnel::detach(old)
    }
    /// Closes the machine's tunnel now. Hold no lock another command needs.
    pub fn remove(&self, id: &str) {
        drop(self.detach(id));
    }
    /// A passive request can only reuse a live tunnel. The caller may reserve
    /// new connections for the recovery coordinator even with auto-retry enabled.
    pub fn endpoint(
        &self,
        id: &str,
        environment_id: &str,
        target: &SshTarget,
        allow_connect: bool,
    ) -> Result<TunnelLease, String> {
        self.endpoint_prepared(id, environment_id, target, allow_connect, None)
    }

    pub(crate) fn endpoint_prepared(
        &self,
        id: &str,
        environment_id: &str,
        target: &SshTarget,
        allow_connect: bool,
        pending: Option<PendingOrder>,
    ) -> Result<TunnelLease, String> {
        self.endpoint_with(
            id,
            environment_id,
            target,
            allow_connect,
            |target, deadline| Tunnel::reconnect(target, deadline, pending),
        )
    }

    fn endpoint_with(
        &self,
        id: &str,
        environment_id: &str,
        target: &SshTarget,
        allow_connect: bool,
        start: impl FnOnce(&SshTarget, Instant) -> Result<Tunnel, String>,
    ) -> Result<TunnelLease, String> {
        let slot = self.slots().entry(id.into()).or_default().clone();
        let busy =
            || "Machine is unreachable right now: a connection attempt is in progress.".to_string();
        let mut current = if allow_connect {
            slot.lock().unwrap_or_else(PoisonError::into_inner)
        } else {
            match slot.try_lock() {
                Ok(guard) => guard,
                Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
                Err(TryLockError::WouldBlock) => return Err(busy()),
            }
        };
        if current.connecting {
            return Err(busy());
        }
        let same_environment = current.environment_id == environment_id;
        if let Some(tunnel) = current.tunnel.as_mut() {
            // A request that read the machine just before its address was edited
            // can start a tunnel to the old one; it is dropped here, not reused.
            let stale = tunnel
                .target
                .as_ref()
                .is_some_and(|started| !same_tunnel_route(started, target));
            if same_environment && tunnel.alive() && !stale {
                return Ok(TunnelLease {
                    endpoint: format!("http://127.0.0.1:{}", tunnel.port),
                    slot: slot.clone(),
                    generation: current.generation,
                });
            }
        }
        let stale = current.tunnel.take();
        // Stopping a stale ssh can wait seconds, so every path out of here
        // releases the slot before `stale` drops.
        if !allow_connect {
            drop(current);
            drop(stale);
            return Err("Machine is unreachable. No active SSH tunnel.".into());
        }
        // A failure belongs to the exact environment and address it dialed; an
        // edited address or credential, or a new environment, dials at once.
        let cached = if current.failed_target.as_ref() == Some(target) && same_environment {
            current
                .failure
                .as_ref()
                .filter(|(when, _)| when.elapsed() < current.cooldown)
                .map(|(_, error)| error.clone())
        } else {
            current.clear_failure();
            None
        };
        if let Some(error) = cached {
            drop(current);
            drop(stale);
            return Err(error);
        }
        current.environment_id = environment_id.into();
        current.connecting = true;
        let network_epoch = current.network_epoch;
        let deadline = Instant::now() + RECONNECT_BUDGET;
        drop(current);
        drop(stale);
        let result = start(target, deadline);
        let mut current = slot.lock().unwrap_or_else(PoisonError::into_inner);
        current.connecting = false;
        // Removal, clear or explicit reconnect can replace the slot while SSH
        // runs. Publish only to the exact slot which admitted this attempt.
        let slots = self.slots();
        if !slots
            .get(id)
            .is_some_and(|active| Arc::ptr_eq(active, &slot))
        {
            return Err(
                "Machine is unreachable: the SSH connection changed during reconnect.".into(),
            );
        }
        match result {
            Ok(tunnel) => {
                self.watch(environment_id, &tunnel);
                let endpoint = format!("http://127.0.0.1:{}", tunnel.port);
                current.clear_failure();
                current.generation = current.generation.wrapping_add(1);
                current.tunnel = Some(tunnel);
                Ok(TunnelLease {
                    endpoint,
                    slot: slot.clone(),
                    generation: current.generation,
                })
            }
            Err(error) if current.network_epoch != network_epoch => Err(error),
            Err(error) => {
                current.failures = current.failures.saturating_add(1);
                current.cooldown = failure_cooldown(current.failures, jitter());
                current.failed_target = Some(target.clone());
                current.failure = Some((Instant::now(), error.clone()));
                Err(error)
            }
        }
    }
    /// Whether ssh reported, since the last time this was asked, that the
    /// machine refused the forwarded connection: the tunnel is fine, but no
    /// host is listening. Reading clears the report so it is not reused.
    pub fn take_host_refusal(&self, id: &str) -> bool {
        let Some(slot) = self.slots().get(id).cloned() else {
            return false;
        };
        // A caller changing the slot can leave this read to the next poll.
        let current = match slot.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(TryLockError::WouldBlock) => return false,
        };
        let Some(tunnel) = current.tunnel.as_ref() else {
            return false;
        };
        let mut text = tunnel.stderr.lock().unwrap_or_else(PoisonError::into_inner);
        let refused = host_refused(&text);
        if refused {
            text.clear();
        }
        refused
    }
    /// Lets the next request start a tunnel at once instead of repeating the
    /// error of a recent failed attempt.
    pub fn forget_failure(&self, id: &str) {
        let Some(slot) = self.slots().get(id).cloned() else {
            return;
        };
        slot.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear_failure();
    }
    /// The network changed: no machine waits out a failure from the last one.
    pub(crate) fn forget_failures(&self) {
        let slots: Vec<_> = self.slots().values().cloned().collect();
        for slot in slots {
            // A login releases its slot while it runs. Its old-network error
            // must not repopulate the memo after this reset.
            let mut current = slot.lock().unwrap_or_else(PoisonError::into_inner);
            current.network_epoch = current.network_epoch.wrapping_add(1);
            current.clear_failure();
        }
    }
    /// Whether the machine has a running tunnel or one being started.
    pub(crate) fn is_up(&self, id: &str) -> bool {
        let Some(slot) = self.slots().get(id).cloned() else {
            return false;
        };
        let current = match slot.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(TryLockError::WouldBlock) => return true,
        };
        current.connecting || current.tunnel.as_ref().is_some_and(Tunnel::alive)
    }
    /// Probes every running tunnel at once. One that carries no traffic any more is
    /// closed and reported like an ssh that ended by itself, so its machine
    /// reconnects now instead of when a request or ssh's own keepalive times out.
    pub(crate) fn close_silent(&self) {
        self.close_silent_with(tunnel_probe::probe);
    }

    fn close_silent_with(&self, probe: impl Fn(u16, bool) -> tunnel_probe::Probe + Sync) {
        let live: Vec<(String, String, TunnelLease)> = {
            let slots: Vec<_> = self
                .slots()
                .iter()
                .map(|(id, slot)| (id.clone(), slot.clone()))
                .collect();
            slots
                .into_iter()
                .filter_map(|(id, slot)| {
                    let current = slot.try_lock().ok()?;
                    let tunnel = current.tunnel.as_ref().filter(|tunnel| tunnel.alive())?;
                    let lease = TunnelLease {
                        endpoint: format!("http://127.0.0.1:{}", tunnel.port),
                        slot: slot.clone(),
                        generation: current.generation,
                    };
                    let environment_id = current.environment_id.clone();
                    drop(current);
                    Some((id, environment_id, lease))
                })
                .collect()
        };
        std::thread::scope(|scope| {
            for (id, environment_id, lease) in live {
                let probe = &probe;
                scope.spawn(move || {
                    if !self.invalidate_unless_healthy_with(&id, &lease, probe) {
                        return;
                    }
                    let sink = self
                        .exit_sink
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .clone();
                    if let Some(sink) = sink {
                        sink(TunnelExit {
                            environment_id,
                            exit_code: None,
                            stderr: String::new(),
                        });
                    }
                });
            }
        });
    }
    /// Closes the leased tunnel after a request failed, unless the tunnel still
    /// carries traffic: its ssh must have exited, or a probe through the
    /// forwarded port must fail. Returns whether it was closed. Blocks for the
    /// probe, so call it off any lock.
    pub fn invalidate_unless_healthy(&self, id: &str, lease: &TunnelLease) -> bool {
        self.invalidate_unless_healthy_with(id, lease, tunnel_probe::probe)
    }

    fn invalidate_unless_healthy_with(
        &self,
        id: &str,
        lease: &TunnelLease,
        probe_fn: impl FnOnce(u16, bool) -> tunnel_probe::Probe,
    ) -> bool {
        let Some(slot) = self.slots().get(id).cloned() else {
            return false;
        };
        if !Arc::ptr_eq(&slot, &lease.slot) {
            return false;
        }
        // Only one caller probes a given tunnel generation at a time, so a burst of
        // requests failing together does not duplicate probes and teardown logs.
        let (alive, port, recent_wake) = match slot.try_lock() {
            Ok(mut current)
                if current.generation == lease.generation
                    && current.probing_generation != Some(lease.generation) =>
            {
                let state = match current.tunnel.as_ref() {
                    Some(tunnel) => (tunnel.alive(), tunnel.port, tunnel.recently_woke()),
                    None => return false,
                };
                current.probing_generation = Some(lease.generation);
                state
            }
            _ => return false,
        };
        struct ProbeGuard {
            slot: Arc<Mutex<Slot>>,
            generation: u64,
        }
        impl Drop for ProbeGuard {
            fn drop(&mut self) {
                let mut current = self.slot.lock().unwrap_or_else(PoisonError::into_inner);
                if current.probing_generation == Some(self.generation) {
                    current.probing_generation = None;
                }
            }
        }
        let _guard = ProbeGuard {
            slot: slot.clone(),
            generation: lease.generation,
        };
        let probe = alive.then(|| probe_fn(port, recent_wake));
        match tunnel_probe::verdict(alive, probe) {
            tunnel_probe::Verdict::Keep => {
                log::info!("ssh tunnel: probe ok, keeping the tunnel");
                false
            }
            tunnel_probe::Verdict::Teardown(reason) => {
                if probe.is_some() {
                    log::warn!("ssh tunnel: probe failed");
                }
                log::warn!("ssh tunnel: teardown, reason: {reason}");
                self.invalidate(id, lease);
                true
            }
        }
    }
    pub fn invalidate(&self, id: &str, lease: &TunnelLease) {
        let Some(slot) = self.slots().get(id).cloned() else {
            return;
        };
        if !Arc::ptr_eq(&slot, &lease.slot) {
            return;
        }
        let mut current = slot.lock().unwrap_or_else(PoisonError::into_inner);
        let closed = (current.generation == lease.generation).then(|| {
            current.clear_failure();
            current.tunnel.take()
        });
        // Stopping ssh can wait seconds; callers connecting to this machine
        // must not park on the slot meanwhile.
        drop(current);
        drop(closed);
    }
    pub fn clear(&self) {
        let old = std::mem::take(&mut *self.slots());
        drop(old);
    }

    /// The address a machine's running tunnel dialed, if it is up.
    pub(crate) fn dialed(&self, id: &str) -> Option<SshTarget> {
        let slot = self.slots().get(id).cloned()?;
        let current = slot.try_lock().ok()?;
        let tunnel = current.tunnel.as_ref().filter(|tunnel| tunnel.alive())?;
        tunnel.dialed.clone()
    }

    /// Whether the machine still has a tunnel slot; a removed machine does not.
    pub(crate) fn has_machine(&self, id: &str) -> bool {
        self.slots().contains_key(id)
    }
    /// Tunnels up for at least `settled` over a later address than their
    /// machine prefers. Never waits on a slot: a busy one is skipped until the
    /// next check.
    pub(crate) fn later_routes(&self, settled: Duration) -> Vec<LaterRoute> {
        let slots: Vec<_> = self
            .slots()
            .iter()
            .map(|(id, slot)| (id.clone(), slot.clone()))
            .collect();
        slots
            .into_iter()
            .filter_map(|(id, slot)| {
                let (saved, dialed, generation) = {
                    let current = slot.try_lock().ok()?;
                    let tunnel = current.tunnel.as_ref().filter(|tunnel| tunnel.alive())?;
                    if tunnel.started.elapsed() < settled {
                        return None;
                    }
                    (
                        tunnel.target.clone()?,
                        tunnel.dialed.clone()?,
                        current.generation,
                    )
                };
                let mut better = candidates(&saved);
                // An address the owner turned off is no longer listed: every one is better.
                let rank = better
                    .iter()
                    .position(|dial| dial.target == dialed.target)
                    .unwrap_or(better.len());
                better.truncate(rank);
                // Another name of the address in use is no better way in.
                if let Some(host) = last_resolved_host(&dialed) {
                    better.retain(|dial| last_resolved_host(dial).as_ref() != Some(&host));
                }
                (!better.is_empty()).then_some(LaterRoute {
                    id,
                    saved,
                    better,
                    slot,
                    generation,
                })
            })
            .collect()
    }

    /// Puts `tunnel` in place of the one `later` saw, if that one still runs
    /// unchanged. The old tunnel is closed on purpose, so no drop is reported;
    /// leases on it stop being current and their callers reconnect at once.
    pub(crate) fn switch(&self, later: &LaterRoute, tunnel: Tunnel) -> bool {
        let unchanged = self
            .slots()
            .get(&later.id)
            .is_some_and(|slot| Arc::ptr_eq(slot, &later.slot));
        if !unchanged {
            return false;
        }
        let mut current = later.slot.lock().unwrap_or_else(PoisonError::into_inner);
        let running = current.tunnel.as_ref().is_some_and(|old| {
            old.alive()
                && old
                    .target
                    .as_ref()
                    .is_some_and(|target| same_tunnel_route(target, &later.saved))
        });
        if current.generation != later.generation || !running {
            return false;
        }
        let environment_id = current.environment_id.clone();
        self.watch(&environment_id, &tunnel);
        current.generation = current.generation.wrapping_add(1);
        current.clear_failure();
        let old = current.tunnel.replace(tunnel);
        drop(current);
        drop(old);
        true
    }
}

/// How this desktop appears in the host's device list.
// A saved authentication change applies to the next SSH handshake. It must not
// tear down an already authenticated tunnel and interrupt active host sessions.
fn same_tunnel_route(left: &SshTarget, right: &SshTarget) -> bool {
    left.target == right.target
        && left.port == right.port
        && left.remote_port == right.remote_port
        && left.alternate == right.alternate
        && left.host_key_alias == right.host_key_alias
}

pub fn device_name() -> String {
    #[cfg(not(windows))]
    let run = |program: &str, args: &[&str]| {
        Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
    };
    #[cfg(target_os = "macos")]
    let name = run("scutil", &["--get", "ComputerName"]).or_else(|| run("hostname", &[]));
    #[cfg(windows)]
    let name = std::env::var("COMPUTERNAME").ok();
    #[cfg(not(any(target_os = "macos", windows)))]
    let name = std::fs::read_to_string("/etc/hostname")
        .ok()
        .or_else(|| run("hostname", &[]));
    let name: String = name
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    if name.is_empty() {
        "bycoda desktop".into()
    } else {
        format!("bycoda on {name}")
    }
}

#[path = "remote_ssh/tunnel_probe.rs"]
mod tunnel_probe;
pub(crate) use tunnel_probe::WakeClock;

#[path = "remote_ssh/race.rs"]
pub(crate) mod race;

#[path = "remote_ssh/config_cache.rs"]
mod config_cache;

#[path = "remote_ssh/reconnect_order.rs"]
mod reconnect_order;

#[path = "remote_ssh/listener_owner.rs"]
mod listener_owner;

#[path = "remote_ssh/mux.rs"]
mod mux;

#[cfg(test)]
#[path = "remote_ssh_tests.rs"]
mod tests;
