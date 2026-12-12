use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
#[cfg(windows)]
use std::sync::atomic::AtomicBool;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::dirs_home;
use crate::session_folder::resolve_session_cwd;

const DATA_EVENT: &str = "pty-data";
const EXIT_EVENT: &str = "pty-exit";
const READ_CHUNK: usize = 32 * 1024;
/// Cap how often a busy PTY hops the webview. Each `emit` is a JS eval; a
/// flood of small reads was thousands per second and froze input.
const PTY_COALESCE: Duration = Duration::from_millis(8);
/// Reads the Windows reader may run ahead of the emitter (about 2 MB).
#[cfg(windows)]
const PTY_QUEUE_CHUNKS: usize = 64;
/// Keystrokes or pastes queued for a terminal whose child is not reading.
const WRITE_QUEUE_LEN: usize = 256;
pub(crate) mod command;
pub(crate) mod status;
#[cfg(unix)]
mod unix_child;
use status::PtyStatus;
/// Output a hidden terminal may hold before it goes out as one batch anyway.
const HIDDEN_FLUSH_BYTES: usize = 1024 * 1024;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PtyData {
    id: String,
    data: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    flow: Option<PtyFlow>,
}

#[derive(Serialize, Clone)]
struct PtyFlow {
    generation: u64,
    sequence: u64,
}
static OUTPUT_GENERATION: AtomicU64 = AtomicU64::new(1);
const OUTPUT_WINDOW_BYTES: usize = 1024 * 1024;

#[derive(Default)]
struct OutputFlow {
    enabled: bool,
    generation: u64,
    sequence: u64,
    pending: VecDeque<(u64, usize)>,
    pending_bytes: usize,
    last_emit: Option<Instant>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PtyExit {
    id: String,
    code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_complete: Option<bool>,
}

/// Output of a terminal no view shows is held here instead of emitted every
/// coalesce window, so a TUI repainting in a background tab costs one IPC per
/// `HIDDEN_FLUSH_BYTES` instead of ~125 a second. Nothing is dropped: a full
/// hold goes out as one batch, and showing the view releases the rest in order.
#[derive(Default)]
struct OutputGate {
    hold: Mutex<OutputHold>,
    flow: Mutex<OutputFlow>,
    available: Condvar,
}

#[derive(Default)]
struct OutputHold {
    hidden: bool,
    held: Vec<u8>,
}

impl OutputHold {
    /// What to emit now for `bytes`; hidden output stays until the hold fills.
    fn pass(&mut self, bytes: &[u8]) -> Option<Vec<u8>> {
        if !self.hidden && self.held.is_empty() {
            return Some(bytes.to_vec());
        }
        self.held.extend_from_slice(bytes);
        (!self.hidden || self.held.len() >= HIDDEN_FLUSH_BYTES)
            .then(|| std::mem::take(&mut self.held))
    }

    /// Records visibility; showing returns the held output to emit first.
    fn set_visible(&mut self, visible: bool) -> Option<Vec<u8>> {
        self.hidden = !visible;
        (visible && !self.held.is_empty()).then(|| std::mem::take(&mut self.held))
    }
}

impl OutputGate {
    fn lock(&self) -> std::sync::MutexGuard<'_, OutputHold> {
        self.hold.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn for_desktop(enabled: bool) -> Self {
        let gate = Self::default();
        gate.set_enabled(enabled);
        gate
    }

    fn set_enabled(&self, enabled: bool) {
        let mut flow = self.flow.lock().unwrap_or_else(|e| e.into_inner());
        if flow.enabled == enabled {
            return;
        }
        flow.enabled = enabled;
        flow.generation = OUTPUT_GENERATION.fetch_add(1, Ordering::Relaxed);
        flow.pending.clear();
        flow.pending_bytes = 0;
        flow.last_emit = None;
        self.available.notify_all();
    }

    fn reset(&self) {
        let mut flow = self.flow.lock().unwrap_or_else(|e| e.into_inner());
        flow.generation = OUTPUT_GENERATION.fetch_add(1, Ordering::Relaxed);
        flow.pending.clear();
        flow.pending_bytes = 0;
        flow.last_emit = None;
        self.available.notify_all();
    }

    fn reserve(&self, bytes: usize) -> Option<PtyFlow> {
        let mut flow = self.flow.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if !flow.enabled {
                return None;
            }
            let full = !flow.pending.is_empty()
                && flow.pending_bytes.saturating_add(bytes) > OUTPUT_WINDOW_BYTES;
            let delay = flow
                .last_emit
                .map(|at| (at + PTY_COALESCE).saturating_duration_since(Instant::now()))
                .unwrap_or_default();
            if !full && delay.is_zero() {
                break;
            }
            let wait = if full {
                Duration::from_millis(100)
            } else {
                delay
            };
            flow = self
                .available
                .wait_timeout(flow, wait)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        flow.sequence += 1;
        let sequence = flow.sequence;
        flow.pending.push_back((sequence, bytes));
        flow.pending_bytes += bytes;
        flow.last_emit = Some(Instant::now());
        Some(PtyFlow {
            generation: flow.generation,
            sequence,
        })
    }

    fn acknowledge(&self, generation: u64, sequence: u64) {
        let mut flow = self.flow.lock().unwrap_or_else(|e| e.into_inner());
        if generation != flow.generation {
            return;
        }
        if let Some(index) = flow
            .pending
            .iter()
            .position(|(pending, _)| *pending == sequence)
        {
            let released: usize = flow.pending.drain(..=index).map(|(_, bytes)| bytes).sum();
            flow.pending_bytes -= released;
            self.available.notify_all();
        }
    }
}

#[cfg(test)]
mod output_flow_tests {
    use super::*;

    #[test]
    fn acknowledgement_and_reset_keep_pending_bytes_in_sync() {
        let gate = OutputGate::for_desktop(true);
        let first = gate.reserve(10).unwrap();
        let second = gate.reserve(20).unwrap();
        gate.acknowledge(first.generation + 1, first.sequence);
        assert_eq!(gate.flow.lock().unwrap().pending_bytes, 30);
        gate.acknowledge(second.generation, second.sequence);
        assert_eq!(gate.flow.lock().unwrap().pending_bytes, 0);
        gate.reserve(15).unwrap();
        gate.reset();
        assert_eq!(gate.flow.lock().unwrap().pending_bytes, 0);
    }
}

struct LivePty {
    _http_proxy: Option<Arc<crate::ssh_http_proxy::HttpProxyLease>>,
    _jump_config: Option<Arc<crate::ssh_jump_config::PreparedJumpConfig>>,
    /// SSH targets never inherit local project access or runtime output capture.
    ssh_identity: Option<String>,
    shell_integration: Option<Arc<Mutex<crate::ssh_shell_integration::ShellIntegration>>>,
    cwd: std::path::PathBuf,
    completion_shell: Option<String>,
    writer: Mutex<Box<dyn Write + Send>>,
    #[cfg(unix)]
    master_fd: std::fs::File,
    #[cfg(unix)]
    child: Option<Arc<unix_child::UnixChild>>,
    #[cfg(windows)]
    master: Mutex<Box<dyn portable_pty::MasterPty + Send>>,
    pid: u32,
    /// Label of the window showing this terminal. A reload keeps the window,
    /// so the PTY outlives the page; destroying the window reaps it.
    owner: Arc<Mutex<String>>,
    output: Arc<OutputGate>,
}

pub struct PtyHost {
    sessions: Mutex<HashMap<String, Arc<LivePty>>>,
    /// Background reaps of closed windows. Shutdown joins them so their
    /// SIGKILLs land before the process exits.
    reapers: Mutex<Vec<thread::JoinHandle<()>>>,
    /// `pty_spawn` runs off the main thread, so two spawns of one id could
    /// both miss `reattach` and race to insert. One at a time, as before.
    spawn_gate: Mutex<()>,
}

impl PtyHost {
    pub(crate) fn conversation_list(&self, cwd: &std::path::Path) -> serde_json::Value {
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        serde_json::json!({"terminals": sessions.iter().filter(|(_, live)| live.ssh_identity.is_none() && crate::worktrees::contains_working_dir(cwd, &live.cwd)).map(|(id, live)| serde_json::json!({"id": id, "cwd": live.cwd, "pid": live.pid})).collect::<Vec<_>>()})
    }
    fn conversation_write(
        &self,
        cwd: &std::path::Path,
        id: &str,
        data: &str,
    ) -> Result<serde_json::Value, String> {
        let live = self.get(id).ok_or("Terminal is not running")?;
        if live.ssh_identity.is_some() || !crate::worktrees::contains_working_dir(cwd, &live.cwd) {
            return Err("Terminal belongs to another project".into());
        }
        if data.is_empty() || data.len() > 65536 {
            return Err("Invalid terminal input".into());
        }
        let mut writer = live.writer.lock().unwrap_or_else(|e| e.into_inner());
        writer
            .write_all(data.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|e| format!("Failed to write to terminal: {e}"))?;
        Ok(serde_json::json!({"accepted": true, "terminalId": id, "bytes": data.len()}))
    }
    pub(crate) fn conversation_write_checked(
        &self,
        app: &AppHandle,
        cwd: &std::path::Path,
        id: &str,
        data: &str,
    ) -> Result<serde_json::Value, String> {
        crate::mobile_pty::desktop_control(app, id)?;
        self.conversation_write(cwd, id, data)
    }
    pub(crate) fn has_working_dir(&self, path: &std::path::Path) -> bool {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .any(|live| {
                live.ssh_identity.is_none()
                    && crate::worktrees::contains_working_dir(path, &live.cwd)
            })
    }

    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            reapers: Mutex::new(Vec::new()),
            spawn_gate: Mutex::new(()),
        }
    }

    fn insert(&self, id: String, live: Arc<LivePty>) -> Option<Arc<LivePty>> {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, live)
    }

    /// Hand a live PTY to the window asking for it. Transfer ownership under
    /// the sessions lock, then redraw without blocking other sessions. `None`
    /// when no PTY runs under `id`, and the caller spawns a fresh one.
    fn reattach(&self, id: &str, owner: &str, cols: u16, rows: u16) -> Option<Result<(), String>> {
        let live = {
            let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            let live = sessions.get(id)?.clone();
            live.set_owner(owner);
            live.output.reset();
            live
        };
        Some(reattach(&live, cols, rows))
    }

    fn get(&self, id: &str) -> Option<Arc<LivePty>> {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
    }

    fn get_for_window(&self, id: &str, owner: &str) -> Result<Arc<LivePty>, String> {
        let live = self.get(id).ok_or("Terminal is not running")?;
        ensure_window(&live, owner)?;
        Ok(live)
    }

    fn remove_for_window(&self, id: &str, owner: &str) -> Result<Option<Arc<LivePty>>, String> {
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(live) = sessions.get(id) {
            ensure_window(live, owner)?;
        }
        let removed = sessions.remove(id);
        if let Some(live) = &removed {
            live.output.set_enabled(false);
        }
        Ok(removed)
    }

    fn kill_for_window(&self, owner: &str) {
        let kids = {
            let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            let ids: Vec<_> = sessions
                .iter()
                .filter(|(_, live)| live.ssh_identity.is_none() || live.owned_by(owner))
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| sessions.remove(&id))
                .collect()
        };
        reap(kids);
    }

    fn output_owner(&self, id: &str, source: &Arc<Mutex<String>>) -> Option<String> {
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if sessions
            .get(id)
            .is_some_and(|live| !Arc::ptr_eq(&live.owner, source))
        {
            return None;
        }
        // Final buffered bytes can outlive removal from the session map. Keep
        // their original owner without holding the master PTY open for them.
        Some(source.lock().unwrap_or_else(|e| e.into_inner()).clone())
    }

    // The Windows exit path retires a terminal by pid; tests exercise it on every platform.
    #[cfg(any(windows, test))]
    fn remove_if_pid(&self, id: &str, pid: u32) -> Option<Arc<LivePty>> {
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if sessions.get(id).map(|live| live.pid) != Some(pid) {
            return None;
        }
        sessions.remove(id)
    }

    #[cfg(unix)]
    fn remove_if_child(
        &self,
        id: &str,
        child: &Arc<unix_child::UnixChild>,
    ) -> Option<Arc<LivePty>> {
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if !sessions
            .get(id)
            .and_then(|live| live.child.as_ref())
            .is_some_and(|live| Arc::ptr_eq(live, child))
        {
            return None;
        }
        sessions.remove(id)
    }

    #[cfg(windows)]
    pub(crate) fn has_sessions(&self) -> bool {
        !self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_empty()
    }

    pub(crate) fn kill_all(&self) {
        let kids: Vec<Arc<LivePty>> = {
            let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            map.drain().map(|(_, live)| live).collect()
        };
        reap(kids);
    }

    /// The terminals of one closed window. Other windows keep theirs.
    pub(crate) fn kill_window(&self, label: &str) {
        let kids: Vec<Arc<LivePty>> = {
            let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            let ids: Vec<String> = map
                .iter()
                .filter(|(_, live)| live.owned_by(label))
                .map(|(id, _)| id.clone())
                .collect();
            ids.iter().filter_map(|id| map.remove(id)).collect()
        };
        reap(kids);
    }

    pub(crate) fn track_reaper(&self, handle: thread::JoinHandle<()>) {
        let mut reapers = self.reapers.lock().unwrap_or_else(|e| e.into_inner());
        reapers.retain(|reaper| !reaper.is_finished());
        reapers.push(handle);
    }

    pub(crate) fn join_reapers(&self) {
        let reapers = std::mem::take(&mut *self.reapers.lock().unwrap_or_else(|e| e.into_inner()));
        for reaper in reapers {
            let _ = reaper.join();
        }
    }
}

impl LivePty {
    /// Holds output while no view shows the terminal; showing it releases what
    /// was held before any newer output.
    fn set_output_visible(&self, app: &AppHandle, id: &str, visible: bool) {
        let mut hold = self.output.lock();
        if let Some(batch) = hold.set_visible(visible) {
            send_pty_data(
                app,
                id,
                self.owner_label(),
                &batch,
                self.ssh_identity.is_some(),
                &self.output,
            );
        }
    }

    fn owned_by(&self, label: &str) -> bool {
        *self.owner.lock().unwrap_or_else(|e| e.into_inner()) == label
    }

    fn owner_label(&self) -> String {
        self.owner.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set_owner(&self, label: &str) {
        *self.owner.lock().unwrap_or_else(|e| e.into_inner()) = label.to_string();
    }
}

fn reap(kids: Vec<Arc<LivePty>>) {
    if kids.is_empty() {
        return;
    }
    #[cfg(unix)]
    unix_child::reap(kids);
    #[cfg(not(unix))]
    {
        let pids: Vec<u32> = kids.iter().map(|live| live.pid).collect();
        for live in kids {
            live.output.set_enabled(false);
        }
        crate::harness::terminate_all(&pids);
    }
}

impl Drop for PtyHost {
    fn drop(&mut self) {
        self.kill_all();
    }
}

/// Off the main thread: opening the PTY and starting the shell takes tens of
/// milliseconds. The terminal is registered before this returns, so a write or
/// resize sent after it resolves finds it.
#[tauri::command(async)]
// Preserve the existing IPC/process-launch argument contract.
pub fn pty_spawn(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    profile: Option<String>,
    command: Option<String>,
    shell_kind: Option<String>,
) -> Result<(), String> {
    let gate_host = host.clone();
    let _gate = gate_host
        .spawn_gate
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let (cols, rows) = (cols.max(2), rows.max(2));
    ensure_identity(host.get(&id).as_deref(), None)?;
    let command_shell = command::launch(
        profile.as_deref(),
        command.as_deref(),
        shell_kind.as_deref(),
    )?;
    if command_shell.is_some() && host.get(&id).is_some() {
        return Err("A command terminal cannot reattach or replay a previous launch.".into());
    }
    // A reloaded page restores its terminals under the same ids while the old
    // shells are still running. Hand the live PTY to the new view instead of
    // hanging up the shell and every job in it.
    if host.get(&id).is_some() {
        crate::mobile_pty::desktop_control(&app, &id)?;
    }
    if let Some(attached) = host.reattach(&id, window.label(), cols, rows) {
        return attached;
    }

    let workdir = if crate::mobile_pty::registered(&app, &id) {
        let path = std::fs::canonicalize(&cwd)
            .map_err(|_| "Mobile PTY working directory is unavailable")?;
        if !path.is_dir() {
            return Err("Mobile PTY working directory is unavailable".into());
        }
        path
    } else {
        working_dir(&cwd)?
    };
    let _reservation = crate::worktree_lifecycle::reserve_spawn(&workdir)?;
    crate::mobile_pty::reserve_native_spawn(&app, &id)?;

    let shell = command_shell.unwrap_or_else(|| shell_for(profile.as_deref()));

    #[cfg(unix)]
    {
        spawn_unix(
            app,
            host,
            window.label(),
            id,
            workdir,
            cols,
            rows,
            shell,
            command.is_some(),
            None,
            None,
            None,
            None,
        )
    }

    #[cfg(windows)]
    {
        spawn_windows(
            app,
            host,
            window.label(),
            id,
            workdir,
            cols,
            rows,
            shell,
            command.is_some(),
            None,
            None,
            None,
            None,
        )
    }

    #[cfg(not(any(unix, windows)))]
    {
        let _ = (app, cwd, cols, rows, shell);
        Err("Terminals are not supported on this platform.".into())
    }
}

#[tauri::command(async)]
pub fn desktop_worktree_removal_lease(
    host: State<'_, PtyHost>,
    client_id: String,
    lease_id: String,
    path: Option<String>,
) -> Result<(), String> {
    if uuid::Uuid::parse_str(&client_id).is_err() || uuid::Uuid::parse_str(&lease_id).is_err() {
        return Err("Invalid desktop removal lease identity.".into());
    }
    let Some(path) = path else {
        crate::worktree_lifecycle::release_desktop_removal_lease(&client_id, &lease_id);
        return Ok(());
    };
    acquire_desktop_removal_lease(
        &host,
        std::path::Path::new(&path),
        client_id,
        lease_id,
        std::time::Duration::from_secs(600),
    )
}

/// Read-only: refuses while a terminal of this desktop runs in the folder. The Host cannot see
/// them, so a managed-workspace cleanup asks here at preview and again before it applies; the
/// Host's own removal lease (above) re-checks under its gate.
#[tauri::command(async)]
pub fn desktop_worktree_terminal_check(
    host: State<'_, PtyHost>,
    path: String,
) -> Result<(), String> {
    assert_no_desktop_terminals(&host, std::path::Path::new(&path))
}

fn assert_no_desktop_terminals(host: &PtyHost, path: &std::path::Path) -> Result<(), String> {
    let path = crate::worktree_lifecycle::canonical_removal_path(path)?;
    if host.has_working_dir(&path) {
        return Err("Close the terminals using this worktree first.".into());
    }
    Ok(())
}

fn acquire_desktop_removal_lease(
    host: &PtyHost,
    path: &std::path::Path,
    client_id: String,
    lease_id: String,
    ttl: std::time::Duration,
) -> Result<(), String> {
    let _gate = host.spawn_gate.lock().unwrap_or_else(|e| e.into_inner());
    let path = crate::worktree_lifecycle::canonical_removal_path(path)?;
    if host
        .sessions
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .any(|live| crate::worktrees::contains_working_dir(&path, &live.cwd))
    {
        return Err("Stop active terminals before removing the worktree.".into());
    }
    // The Host trusts a grant only because this check ran.
    crate::worktree_lifecycle::install_desktop_removal_lease(
        &path,
        client_id.clone(),
        lease_id.clone(),
        ttl,
    )
}

/// Only the window owning a local PTY can query its launch shell's catalog.
/// On the blocking pool: a catalog rebuild spawns the shell and walks PATH.
#[tauri::command]
pub async fn pty_suggestions(
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    prefix: String,
) -> Result<Vec<String>, String> {
    let live = host.get_for_window(&id, window.label())?;
    if live.ssh_identity.is_some() {
        return Err("Local suggestions are unavailable for private terminals".into());
    }
    let shell = live
        .completion_shell
        .clone()
        .ok_or("Shell catalog unavailable")?;
    crate::harness::run_blocking("pty_suggestions", move || {
        Ok(crate::terminal_completion::suggestions(&shell, &prefix))
    })
    .await
}

fn ensure_identity(live: Option<&LivePty>, identity: Option<&str>) -> Result<(), String> {
    if live.is_some_and(|live| live.ssh_identity.as_deref() != identity) {
        return Err("Terminal belongs to another connection; close it before reconnecting".into());
    }
    Ok(())
}

fn ensure_window(live: &LivePty, owner: &str) -> Result<(), String> {
    if live.ssh_identity.is_some() && !live.owned_by(owner) {
        return Err("SSH terminal belongs to another window".into());
    }
    Ok(())
}

pub(crate) fn integration_for_spawn(
    host: &PtyHost,
    id: &str,
    owner: &str,
    mode: Option<&str>,
) -> Result<Option<Arc<Mutex<crate::ssh_shell_integration::ShellIntegration>>>, String> {
    match mode {
        None => Ok(None),
        Some(mode @ ("auto" | "bash" | "zsh" | "powershell")) => {
            if let Some(live) = host.get(id) {
                ensure_window(&live, owner)?;
                if let Some(integration) = &live.shell_integration {
                    if integration
                        .lock()
                        .unwrap_or_else(|error| error.into_inner())
                        .shell_mode()
                        != mode
                    {
                        return Err(
                            "This terminal already belongs to a different shell integration".into(),
                        );
                    }
                    return Ok(Some(integration.clone()));
                }
            }
            Ok(Some(Arc::new(Mutex::new(
                crate::ssh_shell_integration::ShellIntegration::for_shell(mode)?,
            ))))
        }
        _ => Err("Unsupported shell integration".into()),
    }
}

/// Explicit SSH connect only. This uses the same PTY lifecycle, job ownership,
/// window cleanup and byte transport as local terminals, without output logging.
pub(crate) fn spawn_ssh(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    identity: String,
    args: Vec<String>,
    cols: u16,
    rows: u16,
    integration: Option<Arc<Mutex<crate::ssh_shell_integration::ShellIntegration>>>,
    jump_config: Option<Arc<crate::ssh_jump_config::PreparedJumpConfig>>,
    http_proxy: Option<Arc<crate::ssh_http_proxy::HttpProxyLease>>,
) -> Result<(), String> {
    spawn_private_program(
        app,
        window,
        host,
        id,
        identity,
        "ssh",
        args,
        None,
        integration,
        jump_config,
        http_proxy,
        cols,
        rows,
    )
}

fn validate_new_key_path(path: &std::path::Path) -> Result<(), String> {
    if !path.is_absolute()
        || path.to_string_lossy().chars().any(char::is_control)
        || path.file_name().is_none()
        || !path.parent().is_some_and(|parent| parent.is_dir())
    {
        return Err("Choose an absolute new key path in an existing directory".into());
    }
    let public = std::path::PathBuf::from(format!("{}.pub", path.to_string_lossy()));
    for candidate in [path, public.as_path()] {
        match std::fs::symlink_metadata(candidate) {
            Ok(_) => {
                return Err("Key or public key path already exists. Choose a new filename.".into())
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("Could not verify that key path is new".into()),
        }
    }
    Ok(())
}

pub(crate) fn spawn_keygen(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    path: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let identity = serde_json::to_string(&("keygen", &path)).map_err(|_| "Invalid key filename")?;
    let args = keygen_args(&path);
    spawn_private_program(
        app,
        window,
        host,
        id,
        identity,
        "ssh-keygen",
        args,
        Some(path.into()),
        None,
        None,
        None,
        cols,
        rows,
    )
}

fn keygen_args(path: &str) -> Vec<String> {
    vec![
        "-t".into(),
        "ed25519".into(),
        "-a".into(),
        "64".into(),
        "-f".into(),
        path.into(),
    ]
}

#[allow(clippy::too_many_arguments)]
fn spawn_private_program(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    identity: String,
    program: &'static str,
    args: Vec<String>,
    new_key_path: Option<std::path::PathBuf>,
    integration: Option<Arc<Mutex<crate::ssh_shell_integration::ShellIntegration>>>,
    jump_config: Option<Arc<crate::ssh_jump_config::PreparedJumpConfig>>,
    http_proxy: Option<Arc<crate::ssh_http_proxy::HttpProxyLease>>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let gate_host = host.clone();
    let _gate = gate_host
        .spawn_gate
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    crate::mobile_pty::desktop_control(&app, &id)?;
    let (cols, rows) = (cols.max(2), rows.max(2));
    ensure_identity(host.get(&id).as_deref(), Some(&identity))?;
    if let Some(live) = host.get(&id) {
        ensure_window(&live, window.label())?;
    }
    if let Some(attached) = host.reattach(&id, window.label(), cols, rows) {
        return attached;
    }
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err("Invalid terminal identifier".into());
    }
    if let Some(path) = new_key_path {
        validate_new_key_path(&path)?;
    }
    let workdir = dirs_home()
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_dir())
        .ok_or("Home directory is unavailable")?;
    let _reservation = crate::worktree_lifecycle::reserve_spawn(&workdir)?;
    let shell = (program.into(), args, vec![("SSH_ASKPASS_REQUIRE", "never")]);
    #[cfg(unix)]
    return spawn_unix(
        app,
        host,
        window.label(),
        id,
        workdir,
        cols,
        rows,
        shell,
        false,
        Some(identity),
        integration,
        jump_config,
        http_proxy,
    );
    #[cfg(windows)]
    return spawn_windows(
        app,
        host,
        window.label(),
        id,
        workdir,
        cols,
        rows,
        shell,
        false,
        Some(identity),
        integration,
        jump_config,
        http_proxy,
    );
    #[cfg(not(any(unix, windows)))]
    Err("Terminals are not supported on this platform".into())
}

/// The new view starts blank. Resizing and a SIGWINCH make the shell reprint
/// its prompt and a full-screen program redraw, even when the size is the same.
fn reattach(live: &LivePty, cols: u16, rows: u16) -> Result<(), String> {
    #[cfg(unix)]
    {
        resize_fd(std::os::fd::AsRawFd::as_raw_fd(&live.master_fd), cols, rows)?;
        let mut pgrp: libc::pid_t = 0;
        if unsafe {
            libc::ioctl(
                std::os::fd::AsRawFd::as_raw_fd(&live.master_fd),
                libc::TIOCGPGRP,
                &mut pgrp,
            )
        } == 0
            && pgrp > 1
        {
            unsafe {
                libc::kill(-pgrp, libc::SIGWINCH);
            }
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        let master = live.master.lock().unwrap_or_else(|e| e.into_inner());
        master
            .resize(portable_pty::PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| format!("Failed to resize terminal: {err}"))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (live, cols, rows);
        Ok(())
    }
}

/// Stays on the main thread on purpose: the webview's writes arrive there in
/// order, and the writer only queues them for the terminal's own
/// writer thread, so a child that stops reading cannot hang the UI.
#[tauri::command]
pub fn pty_write(
    window: tauri::Window,
    host: State<PtyHost>,
    id: String,
    data: String,
) -> Result<(), String> {
    crate::mobile_pty::desktop_control(window.app_handle(), &id)?;
    let live = host.get_for_window(&id, window.label())?;
    write_shell_input(&live, &id, &data, |event| {
        emit_shell_event(window.app_handle(), window.label(), event)
    })
}

fn write_shell_input(
    live: &LivePty,
    id: &str,
    data: &str,
    mut emit: impl FnMut(crate::ssh_shell_integration::ShellEvent),
) -> Result<(), String> {
    // The writer is the transport ordering gate. State is never held across
    // potentially blocking Unix I/O, so output parsing can always progress.
    let mut writer = live.writer.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(integration) = &live.shell_integration {
        let event = integration
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .input_changed(id, data);
        emit(event);
    }
    write_locked(writer.as_mut(), data.as_bytes())
}

fn write_locked(writer: &mut dyn Write, data: &[u8]) -> Result<(), String> {
    writer
        .write_all(data)
        .and_then(|_| writer.flush())
        .map_err(|e| format!("Failed to write to terminal: {e}"))
}

pub(crate) fn mobile_write(
    app: &AppHandle,
    owner: &str,
    id: &str,
    bytes: &[u8],
) -> Result<(), String> {
    let host = app.state::<PtyHost>();
    let live = host.get_for_window(id, owner)?;
    if live.ssh_identity.is_some() {
        return Err("Private terminal is not a mobile PTY".into());
    }
    let mut writer = live.writer.lock().unwrap_or_else(|e| e.into_inner());
    write_locked(writer.as_mut(), bytes)
}
pub(crate) fn mobile_resize(
    app: &AppHandle,
    owner: &str,
    id: &str,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let host = app.state::<PtyHost>();
    let live = host.get_for_window(id, owner)?;
    if live.ssh_identity.is_some() {
        return Err("Private terminal is not a mobile PTY".into());
    }
    resize_live(&live, cols, rows)
}

/// On a blocking thread: ConPTY's resize waits on conhost, which stalls while
/// it is busy writing output. On the main thread that froze the whole window,
/// and on an async worker it would starve other commands.
#[tauri::command]
pub async fn pty_resize(
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    crate::mobile_pty::desktop_control(window.app_handle(), &id)?;
    let live = host.get_for_window(&id, window.label())?;
    tauri::async_runtime::spawn_blocking(move || resize_live(&live, cols, rows))
        .await
        .map_err(|e| e.to_string())?
}

fn resize_live(live: &LivePty, cols: u16, rows: u16) -> Result<(), String> {
    #[cfg(unix)]
    {
        resize_fd(
            std::os::fd::AsRawFd::as_raw_fd(&live.master_fd),
            cols.max(2),
            rows.max(2),
        )
    }
    #[cfg(windows)]
    {
        let master = live.master.lock().unwrap_or_else(|e| e.into_inner());
        master
            .resize(portable_pty::PtySize {
                rows: rows.max(2),
                cols: cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| format!("Failed to resize terminal: {err}"))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (live, cols, rows);
        Err("Terminals are not supported on this platform.".into())
    }
}

/// Off the main thread: process lookup can fall back to `ps`. Visible terminals
/// poll once a second; Linux normally reads argv directly from `/proc`.
#[tauri::command]
pub async fn pty_status(
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
) -> Result<PtyStatus, String> {
    let live = host.get_for_window(&id, window.label())?;
    tauri::async_runtime::spawn_blocking(move || status_live(live))
        .await
        .map_err(|err| err.to_string())?
}

fn status_live(live: Arc<LivePty>) -> Result<PtyStatus, String> {
    if live.ssh_identity.is_some() {
        return Ok(PtyStatus {
            foreground: None,
            supported: false,
        });
    }
    #[cfg(unix)]
    {
        let foreground =
            foreground_label(std::os::fd::AsRawFd::as_raw_fd(&live.master_fd), live.pid);
        Ok(PtyStatus {
            foreground,
            supported: true,
        })
    }
    #[cfg(windows)]
    {
        Ok(status::windows_status(live.pid))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = live;
        Ok(PtyStatus {
            foreground: None,
            supported: false,
        })
    }
}

/// A hidden terminal that exits still delivers what it held before the exit notice.
#[cfg(windows)]
fn release_held_output(host: &PtyHost, app: &AppHandle, id: &str, pid: u32) {
    if let Some(live) = host.get(id).filter(|live| live.pid == pid) {
        live.output.set_enabled(false);
        live.set_output_visible(app, id, true);
    }
}

/// The view reports whether the terminal is on screen. Hidden output is held
/// (see `OutputGate`) and released in order once it is shown again.
#[tauri::command]
pub async fn pty_set_visible(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    visible: bool,
) -> Result<(), String> {
    let live = host.get_for_window(&id, window.label())?;
    tauri::async_runtime::spawn_blocking(move || live.set_output_visible(&app, &id, visible))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_output_ack(
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    generation: u64,
    sequence: u64,
) -> Result<(), String> {
    host.get_for_window(&id, window.label())?
        .output
        .acknowledge(generation, sequence);
    Ok(())
}

#[tauri::command]
pub fn pty_output_flow(
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    host.get_for_window(&id, window.label())?
        .output
        .set_enabled(enabled);
    Ok(())
}

/// The terminal leaves the map on the calling thread, so a respawn of the same
/// id right after cannot see it. Only the Windows `taskkill` wait moves to the
/// blocking pool; the signals on Unix return at once.
#[tauri::command]
pub fn pty_kill(window: tauri::Window, host: State<PtyHost>, id: String) -> Result<(), String> {
    if let Some(live) = host.remove_for_window(&id, window.label())? {
        #[cfg(windows)]
        {
            tauri::async_runtime::spawn_blocking(move || {
                terminate(live.pid);
                drop(live);
            });
        }
        #[cfg(not(windows))]
        {
            if let Some(child) = &live.child {
                child.terminate();
            }
        }
    }
    Ok(())
}

/// Off the main thread: `kill_all` waits for the shells to die before it
/// returns, and a window close calls this while the app keeps running.
#[tauri::command(async)]
pub fn pty_kill_all(window: tauri::Window, host: State<'_, PtyHost>) -> Result<(), String> {
    host.kill_for_window(window.label());
    Ok(())
}

#[cfg(unix)]
// Preserve the existing IPC/process-launch argument contract.
#[allow(clippy::too_many_arguments)]
fn spawn_unix(
    app: AppHandle,
    host: State<PtyHost>,
    owner: &str,
    id: String,
    workdir: std::path::PathBuf,
    cols: u16,
    rows: u16,
    (shell, args, env): LaunchShell,
    one_shot: bool,
    ssh_identity: Option<String>,
    integration: Option<Arc<Mutex<crate::ssh_shell_integration::ShellIntegration>>>,
    jump_config: Option<Arc<crate::ssh_jump_config::PreparedJumpConfig>>,
    http_proxy: Option<Arc<crate::ssh_http_proxy::HttpProxyLease>>,
) -> Result<(), String> {
    let private = ssh_identity.is_some();

    use std::fs::File;
    use std::os::unix::io::{AsRawFd, FromRawFd};
    use std::os::unix::process::CommandExt;
    use std::process::Command;

    let (master_fd, slave_fd) = open_pty(cols, rows)?;
    let master = unsafe { File::from_raw_fd(master_fd) };
    let slave = unsafe { File::from_raw_fd(slave_fd) };

    let mut cmd = Command::new(&shell);
    if let Some(proxy) = &http_proxy {
        cmd.envs(proxy.environment());
    }
    cmd.envs(env.iter().copied());
    cmd.args(&args)
        .current_dir(&workdir)
        .stdin(dup_stdio(slave.as_raw_fd())?)
        .stdout(dup_stdio(slave.as_raw_fd())?)
        .stderr(dup_stdio(slave.as_raw_fd())?)
        .env("TERM", "xterm-256color")
        .env("COLORTERM", "truecolor")
        .env("COLORFGBG", "15;0")
        .env("TERM_PROGRAM", "bycoda")
        .env("PATH", crate::harness::gui_search_path());
    if let Some(home) = dirs_home() {
        cmd.env("HOME", &home);
    }
    cmd.env("PWD", &workdir);

    // setsid() already creates a new session and process group. Calling
    // process_group(0) first makes the child a group leader, so setsid()
    // fails with EPERM ("Operation not permitted").
    let slave_fd = slave.as_raw_fd();
    unsafe {
        cmd.pre_exec(move || {
            if libc::setsid() < 0 {
                return Err(std::io::Error::last_os_error());
            }
            // Controlling tty is best-effort; the shell still runs without it.
            let _ = libc::ioctl(0, libc::TIOCSCTTY as _, 0);
            if slave_fd > 2 {
                libc::close(slave_fd);
            }
            Ok(())
        });
    }

    set_cloexec(master.as_raw_fd());
    let io = (|| -> Result<_, String> {
        let reader = unsafe { File::from_raw_fd(dup_fd(master.as_raw_fd())?) };
        let writer = unsafe { File::from_raw_fd(dup_fd(master.as_raw_fd())?) };
        Ok((reader, writer))
    })();
    let (reader, writer) = match io {
        Ok(io) => io,
        Err(error) => {
            return Err(error);
        }
    };
    let workspace = crate::worktree_lifecycle::reserve_spawn(&workdir)?;
    let spawned = cmd.spawn();
    drop(slave);
    let child = match spawned {
        Ok(child) => child,
        Err(error) => {
            return Err(format!("Failed to start {shell}: {error}"));
        }
    };
    let pid = child.id();
    let child = Arc::new(unix_child::UnixChild::new(child));

    let live = Arc::new(LivePty {
        _http_proxy: http_proxy,
        _jump_config: jump_config,
        ssh_identity: ssh_identity.clone(),
        shell_integration: integration.clone(),
        cwd: workdir.clone(),
        completion_shell: (!private).then(|| shell.clone()),
        writer: Mutex::new(Box::new(QueuedWriter::spawn(Box::new(writer)))),
        master_fd: master,
        child: Some(child.clone()),
        pid,
        owner: Arc::new(Mutex::new(owner.to_string())),
        output: Arc::new(OutputGate::for_desktop(!crate::mobile_pty::registered(
            &app, &id,
        ))),
    });
    let data_owner = live.owner.clone();
    let data_output = live.output.clone();
    host.insert(id.clone(), live);

    let (terminal_logs, log_exit) =
        crate::pty_runtime_logs::start(ssh_identity.is_none(), &app, &workdir);
    let data_app = app.clone();
    let data_id = id.clone();
    let mobile_generation = crate::mobile_pty::native_generation(&app, &id);
    let data_generation = mobile_generation.clone();
    let data_child = child.clone();
    let (drained, drain) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let mut file = reader;
        let fd = file.as_raw_fd();
        let mut buf = vec![0_u8; READ_CHUNK];
        let mut acc = Vec::with_capacity(READ_CHUNK);
        let mut last_emit = Instant::now();
        let mut complete = false;
        let mut exit_deadline = None;
        loop {
            let timeout = if acc.is_empty() {
                Duration::from_millis(250)
            } else {
                PTY_COALESCE.saturating_sub(last_emit.elapsed())
            };
            if !unix_child::reader_ready(fd, &data_child, &mut exit_deadline, timeout) {
                if exit_deadline.is_some_and(|deadline| Instant::now() >= deadline) {
                    break;
                }
                if acc.is_empty() {
                    continue;
                }
            }
            if acc.is_empty() {
                match file.read(&mut buf) {
                    Ok(0) => {
                        complete = true;
                        break;
                    }
                    Ok(n) => {
                        acc.extend_from_slice(&buf[..n]);
                        unix_child::output_read(&mut exit_deadline);
                        last_emit = Instant::now();
                    }
                    Err(error) => {
                        complete =
                            cfg!(target_os = "linux") && error.raw_os_error() == Some(libc::EIO);
                        break;
                    }
                }
            } else if pty_should_flush(acc.len(), last_emit.elapsed())
                || !wait_readable(fd, PTY_COALESCE.saturating_sub(last_emit.elapsed()))
            {
                if let Some(logs) = &terminal_logs {
                    logs.push(&acc);
                }
                emit_pty_data(
                    &data_app,
                    &data_id,
                    &data_owner,
                    &data_output,
                    &acc,
                    private,
                    &integration,
                );
                acc.clear();
                last_emit = Instant::now();
            } else {
                match file.read(&mut buf) {
                    Ok(0) => {
                        complete = true;
                        break;
                    }
                    Ok(n) => {
                        acc.extend_from_slice(&buf[..n]);
                        unix_child::output_read(&mut exit_deadline);
                    }
                    Err(error) => {
                        complete =
                            cfg!(target_os = "linux") && error.raw_os_error() == Some(libc::EIO);
                        break;
                    }
                }
            }
        }
        if let Some(logs) = &terminal_logs {
            logs.push(&acc);
        }
        emit_pty_data(
            &data_app,
            &data_id,
            &data_owner,
            &data_output,
            &acc,
            private,
            &integration,
        );
        if !private {
            if let Some(generation) = data_generation.as_deref() {
                crate::mobile_pty::drained(&data_app, &data_id, generation, complete);
            }
        }
        let _ = drained.send(complete);
    });

    let wait_app = app;
    let wait_id = id;
    thread::spawn(move || {
        // Window teardown can remove the registry entry before the shell exits.
        let _workspace = workspace;
        let exit = child.wait();
        let output_complete = command::await_drain(one_shot, drain);
        let code = crate::pty_runtime_logs::report_exit(log_exit.as_ref(), exit.as_ref().ok());
        if exit.is_ok() && !private {
            if let Some(generation) = mobile_generation.as_deref() {
                crate::mobile_pty::exited(&wait_app, &wait_id, generation, code);
            }
        }

        // Only announce this child. A remount/respawn reuses the id, and the
        // previous wait thread must not paint "[process exited]" on the new PTY
        // or yank the replacement out of the host map. A failed wait still
        // retires this child, so the pane is not left registered without an exit.
        let owner = wait_app.try_state::<PtyHost>().and_then(|host| {
            host.remove_if_child(&wait_id, &child).map(|live| {
                live.output.set_enabled(false);
                live.set_output_visible(&wait_app, &wait_id, true);
                live.owner_label()
            })
        });
        if let Some(owner) = owner {
            emit_to_owner(
                &wait_app,
                Some(owner),
                EXIT_EVENT,
                PtyExit {
                    id: wait_id,
                    code,
                    output_complete,
                },
                private,
            );
        }
    });

    Ok(())
}

#[cfg(windows)]
// Preserve the existing IPC/process-launch argument contract.
#[allow(clippy::too_many_arguments)]
fn spawn_windows(
    app: AppHandle,
    host: State<PtyHost>,
    owner: &str,
    id: String,
    workdir: std::path::PathBuf,
    cols: u16,
    rows: u16,
    (shell, args, env): LaunchShell,
    one_shot: bool,
    ssh_identity: Option<String>,
    integration: Option<Arc<Mutex<crate::ssh_shell_integration::ShellIntegration>>>,
    jump_config: Option<Arc<crate::ssh_jump_config::PreparedJumpConfig>>,
    http_proxy: Option<Arc<crate::ssh_http_proxy::HttpProxyLease>>,
) -> Result<(), String> {
    let private = ssh_identity.is_some();

    use portable_pty::{native_pty_system, CommandBuilder, PtySize};

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|err| format!("Failed to open terminal: {err}"))?;

    let mut cmd = CommandBuilder::new(&shell);
    if let Some(proxy) = &http_proxy {
        for (key, value) in proxy.environment() {
            cmd.env(key, value);
        }
    }
    cmd.args(&args);
    cmd.cwd(&workdir);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("COLORFGBG", "15;0");
    cmd.env("TERM_PROGRAM", "bycoda");
    cmd.env("PATH", crate::harness::gui_search_path());
    if let Some(home) = dirs_home() {
        cmd.env("HOME", &home);
        cmd.env("USERPROFILE", &home);
    }
    cmd.env("PWD", workdir.to_string_lossy().as_ref());
    for (key, value) in &env {
        cmd.env(key, value);
    }

    // Allocate I/O before creating a child. A failed pipe allocation must not
    // leave a running SSH process outside the registered terminal lifecycle.
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|err| format!("Failed to read terminal: {err}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|err| format!("Failed to write to terminal: {err}"))?;

    let workspace = crate::worktree_lifecycle::reserve_spawn(&workdir)?;
    let mut child = crate::windows::spawn_pty(pair.slave.as_ref(), cmd)
        .map_err(|err| format!("Failed to start {shell}: {err}"))?;
    let pid = child.process_id().unwrap_or(0);

    let live = Arc::new(LivePty {
        _http_proxy: http_proxy,
        _jump_config: jump_config,
        ssh_identity: ssh_identity.clone(),
        shell_integration: integration.clone(),
        cwd: workdir.clone(),
        completion_shell: (!private).then(|| shell.clone()),
        writer: Mutex::new(Box::new(QueuedWriter::spawn(writer))),
        master: Mutex::new(pair.master),
        pid,
        owner: Arc::new(Mutex::new(owner.to_string())),
        output: Arc::new(OutputGate::for_desktop(!crate::mobile_pty::registered(
            &app, &id,
        ))),
    });
    let data_owner = live.owner.clone();
    let data_output = live.output.clone();
    host.insert(id.clone(), live);

    let (terminal_logs, log_exit) =
        crate::pty_runtime_logs::start(ssh_identity.is_none(), &app, &workdir);
    let data_app = app.clone();
    let data_id = id.clone();
    let mobile_generation = crate::mobile_pty::native_generation(&app, &id);
    let data_generation = mobile_generation.clone();
    // A blocking read on the ConPTY pipe cannot be polled with a timeout, so
    // this thread only reads; the emitter below owns the timed drain. The
    // bounded queue makes a flooding child wait instead of piling up memory.
    // Either side ending closes the channel and stops the other.
    let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(PTY_QUEUE_CHUNKS);
    let drain_complete = Arc::new(AtomicBool::new(false));
    let reader_complete = drain_complete.clone();
    let (drained, drain) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let mut buf = vec![0_u8; READ_CHUNK];
        loop {
            // ConPTY returns filedescriptor::FileDescriptor (vendor/portable-pty
            // win/conpty.rs); its Windows Read maps BrokenPipe to Ok(0).
            match reader.read(&mut buf) {
                Ok(0) => {
                    reader_complete.store(true, Ordering::Release);
                    break;
                }
                Err(_) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    thread::spawn(move || {
        coalesce_chunks(&rx, PTY_COALESCE, READ_CHUNK, |bytes| {
            if let Some(logs) = &terminal_logs {
                logs.push(bytes);
            }
            emit_pty_data(
                &data_app,
                &data_id,
                &data_owner,
                &data_output,
                bytes,
                private,
                &integration,
            )
        });
        if !private {
            if let Some(generation) = data_generation.as_deref() {
                crate::mobile_pty::drained(
                    &data_app,
                    &data_id,
                    generation,
                    drain_complete.load(Ordering::Acquire),
                );
            }
        }
        let _ = drained.send(drain_complete.load(Ordering::Acquire));
    });

    let wait_app = app;
    let wait_id = id;
    thread::spawn(move || {
        // Window teardown can remove the registry entry before the shell exits.
        let _workspace = workspace;
        let exit = child.wait();
        // ConPTY keeps its output pipe open until the pseudoconsole closes, and the
        // registered `LivePty` (its master) is its last owner. Retire it before awaiting
        // the drain so the reader reaches end-of-file; later bytes keep their owner
        // through `PtyHost::output_owner`.
        let owner = if let Some(host) = wait_app.try_state::<PtyHost>() {
            release_held_output(&host, &wait_app, &wait_id, pid);
            host.remove_if_pid(&wait_id, pid)
                .map(|live| live.owner_label())
        } else {
            None
        };
        let output_complete = command::await_drain(one_shot, drain);
        let code = crate::pty_runtime_logs::report_exit(log_exit.as_ref(), exit.as_ref().ok());
        if exit.is_ok() && !private {
            if let Some(generation) = mobile_generation.as_deref() {
                crate::mobile_pty::exited(&wait_app, &wait_id, generation, code);
            }
        }

        if let Some(owner) = owner {
            emit_to_owner(
                &wait_app,
                Some(owner),
                EXIT_EVENT,
                PtyExit {
                    id: wait_id,
                    code,
                    output_complete,
                },
                private,
            );
        }
    });

    Ok(())
}

fn working_dir(cwd: &str) -> Result<std::path::PathBuf, String> {
    let path = resolve_session_cwd(cwd)?;
    if path.is_dir() {
        return Ok(path);
    }
    Ok(dirs_home().map(std::path::PathBuf::from).unwrap_or(path))
}

/// A shell to start: its path, its arguments, and environment it needs.
type LaunchShell = (String, Vec<String>, Vec<(&'static str, &'static str)>);

#[cfg(all(test, windows))]
#[path = "ssh_keygen_tests.rs"]
mod keygen_tests;

/// The terminal profile `profile` names, the default one, or the old
/// fallback when no shell could be listed.
fn shell_for(profile: Option<&str>) -> LaunchShell {
    match crate::terminal_profiles::resolve(profile) {
        Some(found) => (
            found.path.clone(),
            crate::terminal_profiles::terminal_args(&found),
            crate::terminal_profiles::profile_env(&found),
        ),
        None => {
            let (shell, args) = default_shell();
            (shell, args, Vec::new())
        }
    }
}

fn default_shell() -> (String, Vec<String>) {
    #[cfg(windows)]
    {
        if let Ok(comspec) = std::env::var("COMSPEC") {
            if !comspec.is_empty() {
                return (comspec, Vec::new());
            }
        }
        ("powershell.exe".into(), vec!["-NoLogo".into()])
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|shell| !shell.is_empty())
            .unwrap_or_else(|| {
                if cfg!(target_os = "macos") {
                    "/bin/zsh".into()
                } else {
                    "/bin/bash".into()
                }
            });
        let args = login_args(&shell)
            .iter()
            .map(|arg| (*arg).to_string())
            .collect();
        (shell, args)
    }
}

#[cfg(not(windows))]
fn login_args(shell: &str) -> &'static [&'static str] {
    match std::path::Path::new(shell)
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or(shell)
    {
        "zsh" | "bash" | "sh" | "fish" => &["-l"],
        _ => &[],
    }
}

#[cfg(windows)]
fn terminate(pid: u32) {
    if pid == 0 || pid == 1 {
        return;
    }
    let mut cmd = std::process::Command::new("taskkill");
    crate::hide_window_console(&mut cmd);
    if let Ok(mut child) = cmd
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    {
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) | Err(_) => break,
                // Callers run on the blocking pool; a large tree under load can take seconds,
                // and killing taskkill early leaves the rest of the tree running.
                Ok(None) if started.elapsed() >= Duration::from_secs(8) => {
                    let _ = child.kill();
                    break;
                }
                Ok(None) => thread::sleep(Duration::from_millis(25)),
            }
        }
    }
}

#[cfg(unix)]
fn open_pty(cols: u16, rows: u16) -> Result<(i32, i32), String> {
    let master = unsafe { libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY) };
    if master < 0 {
        return Err(os_err("Failed to open terminal"));
    }
    if unsafe { libc::grantpt(master) } != 0 || unsafe { libc::unlockpt(master) } != 0 {
        close_fd(master);
        return Err(os_err("Failed to unlock terminal"));
    }
    let name = slave_name(master).inspect_err(|_| {
        close_fd(master);
    })?;
    let slave = unsafe { libc::open(name.as_ptr(), libc::O_RDWR | libc::O_NOCTTY) };
    if slave < 0 {
        close_fd(master);
        return Err(os_err("Failed to open terminal slave"));
    }
    if let Err(err) = resize_fd(master, cols, rows) {
        close_fd(master);
        close_fd(slave);
        return Err(err);
    }
    Ok((master, slave))
}

#[cfg(unix)]
fn slave_name(master: i32) -> Result<std::ffi::CString, String> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        let mut buf = vec![0 as libc::c_char; 64];
        let ret = unsafe { libc::ptsname_r(master, buf.as_mut_ptr(), buf.len()) };
        if ret != 0 {
            return Err(os_err("Failed to resolve terminal name"));
        }
        let last = buf.len() - 1;
        buf[last] = 0;
        Ok(unsafe { std::ffi::CStr::from_ptr(buf.as_ptr()) }.to_owned())
    }

    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    {
        let ptr = unsafe { libc::ptsname(master) };
        if ptr.is_null() {
            return Err(os_err("Failed to resolve terminal name"));
        }
        Ok(unsafe { std::ffi::CStr::from_ptr(ptr) }.to_owned())
    }
}

#[cfg(unix)]
fn resize_fd(fd: i32, cols: u16, rows: u16) -> Result<(), String> {
    let size = libc::winsize {
        ws_row: rows,
        ws_col: cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    if unsafe { libc::ioctl(fd, libc::TIOCSWINSZ, &size) } != 0 {
        return Err(os_err("Failed to resize terminal"));
    }
    Ok(())
}

#[cfg(unix)]
fn dup_fd(fd: i32) -> Result<i32, String> {
    let next = unsafe { libc::dup(fd) };
    if next < 0 {
        return Err(os_err("Failed to duplicate terminal"));
    }
    Ok(next)
}

#[cfg(unix)]
fn dup_stdio(fd: i32) -> Result<std::process::Stdio, String> {
    use std::os::unix::io::FromRawFd;
    let next = dup_fd(fd)?;
    Ok(unsafe { std::process::Stdio::from_raw_fd(next) })
}

#[cfg(unix)]
fn set_cloexec(fd: i32) {
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags >= 0 {
            libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
        }
    }
}

#[cfg(unix)]
fn close_fd(fd: i32) {
    if fd >= 0 {
        unsafe {
            libc::close(fd);
        }
    }
}

#[cfg(unix)]
fn os_err(ctx: &str) -> String {
    format!("{ctx}: {}", std::io::Error::last_os_error())
}

fn emit_pty_data(
    app: &AppHandle,
    id: &str,
    source: &Arc<Mutex<String>>,
    output: &OutputGate,
    bytes: &[u8],
    private: bool,
    integration: &Option<Arc<Mutex<crate::ssh_shell_integration::ShellIntegration>>>,
) {
    if bytes.is_empty() {
        return;
    }
    // Read at emit time: reattachment moves the same shell, while a new spawn
    // under the same id must never receive bytes buffered by its predecessor.
    let Some(owner) = app
        .try_state::<PtyHost>()
        .and_then(|host| host.output_owner(id, source))
    else {
        return;
    };
    let filtered;
    let bytes = if let Some(integration) = integration {
        let (visible, events) = integration
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .filter(id, bytes);
        for event in events {
            emit_shell_event(app, &owner, event);
        }
        filtered = visible;
        filtered.as_slice()
    } else {
        bytes
    };
    if bytes.is_empty() {
        return;
    }
    if !private {
        crate::mobile_pty::output(app, id, &owner, bytes);
    }
    // Emitting under the gate keeps a release on show ahead of newer output.
    let mut hold = output.lock();
    if let Some(batch) = hold.pass(bytes) {
        send_pty_data(app, id, owner, &batch, private, output);
    }
}

fn send_pty_data(
    app: &AppHandle,
    id: &str,
    owner: String,
    bytes: &[u8],
    private: bool,
    output: &OutputGate,
) {
    let flow = output.reserve(bytes.len());
    let data = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
    emit_to_owner(
        app,
        Some(owner),
        DATA_EVENT,
        PtyData {
            id: id.to_string(),
            data,
            flow,
        },
        private,
    );
}

/// Private SSH payloads fail closed if their owner disappears or delivery fails.
/// Local terminals retain their existing broadcast fallback.
fn emit_to_owner<P: Serialize + Clone>(
    app: &AppHandle,
    owner: Option<String>,
    event: &str,
    payload: P,
    private: bool,
) {
    if let Some(label) = owner {
        if app.get_webview_window(&label).is_some()
            && app.emit_to(label.as_str(), event, payload.clone()).is_ok()
        {
            return;
        }
    }
    if allow_broadcast_fallback(private) {
        let _ = app.emit(event, payload);
    }
}

fn allow_broadcast_fallback(private: bool) -> bool {
    !private
}

fn emit_shell_event(app: &AppHandle, owner: &str, event: crate::ssh_shell_integration::ShellEvent) {
    if app.get_webview_window(owner).is_some() {
        let _ = app.emit_to(owner, "ssh-shell-state", event);
    }
}

fn request_shell_snapshot(
    live: &LivePty,
    id: &str,
    source: &str,
    mut emit: impl FnMut(crate::ssh_shell_integration::ShellEvent),
) -> Result<String, String> {
    let integration = live
        .shell_integration
        .as_ref()
        .ok_or("This terminal has no opted-in shell integration")?;
    let mut writer = live.writer.lock().unwrap_or_else(|e| e.into_inner());
    let (request_id, event) = integration
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .request_with_source(id, source)?;
    emit(event);
    write_locked(
        writer.as_mut(),
        crate::ssh_shell_integration::request_keys(source)?,
    )?;
    Ok(request_id)
}

#[tauri::command]
pub fn ssh_terminal_suggestions_request(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    source: Option<String>,
) -> Result<String, String> {
    let live = host.get_for_window(&id, window.label())?;
    let integration = live
        .shell_integration
        .as_ref()
        .ok_or("This terminal has no opted-in shell integration")?
        .clone();
    let request_id = request_shell_snapshot(
        &live,
        &id,
        source.as_deref().unwrap_or("reviewed"),
        |event| emit_shell_event(&app, window.label(), event),
    )?;
    let acknowledgement = request_id.clone();
    // The 1.5 s deadline runs on the async runtime's timer, not a parked OS
    // thread per request. The wake-time checks below stay as they were: a
    // terminal that has gone or a request that was answered or replaced
    // yields no event.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let Some(host) = app.try_state::<PtyHost>() else {
            return;
        };
        if !host
            .get(&id)
            .is_some_and(|current| Arc::ptr_eq(&current, &live))
        {
            return;
        }
        let event = integration
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .timeout(&id, &request_id);
        if let Some(event) = event {
            emit_shell_event(&app, &live.owner_label(), event);
        }
    });
    Ok(acknowledgement)
}

fn insert_shell_value(
    app: &AppHandle,
    window: &tauri::Window,
    host: &PtyHost,
    id: &str,
    request_id: &str,
    value: &str,
    command: bool,
) -> Result<(), String> {
    let live = host.get_for_window(id, window.label())?;
    let integration = live
        .shell_integration
        .as_ref()
        .ok_or("This terminal has no opted-in shell integration")?;
    let mut writer = live.writer.lock().unwrap_or_else(|e| e.into_inner());
    let (insertion, event) = {
        let mut integration = integration.lock().unwrap_or_else(|e| e.into_inner());
        let insertion = integration.accept(request_id, value, command)?;
        (insertion, integration.dismiss(id))
    };
    emit_shell_event(app, window.label(), event);
    write_locked(writer.as_mut(), insertion.as_bytes())
}
#[tauri::command]
pub fn ssh_terminal_suggestion_accept(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    request_id: String,
    value: String,
) -> Result<(), String> {
    insert_shell_value(&app, &window, &host, &id, &request_id, &value, false)
}
/// Accepts a completion filtered by the view from the shell's prompt-time
/// catalog. Unlike a snapshot request, nothing reaches the shell until here.
#[tauri::command]
pub fn ssh_terminal_catalog_accept(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    prefix: String,
    value: String,
) -> Result<(), String> {
    let live = host.get_for_window(&id, window.label())?;
    let integration = live
        .shell_integration
        .as_ref()
        .ok_or("This terminal has no opted-in shell integration")?;
    let mut writer = live.writer.lock().unwrap_or_else(|e| e.into_inner());
    let (insertion, event) = {
        let mut integration = integration.lock().unwrap_or_else(|e| e.into_inner());
        let insertion = integration.accept_catalog(&prefix, &value)?;
        (insertion, integration.dismiss(&id))
    };
    emit_shell_event(&app, window.label(), event);
    write_locked(writer.as_mut(), insertion.as_bytes())
}
#[tauri::command]
pub fn ssh_terminal_command_insert(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
    request_id: String,
    value: String,
) -> Result<(), String> {
    insert_shell_value(&app, &window, &host, &id, &request_id, &value, true)
}
#[tauri::command]
pub fn ssh_terminal_suggestions_dismiss(
    app: AppHandle,
    window: tauri::Window,
    host: State<'_, PtyHost>,
    id: String,
) -> Result<(), String> {
    let live = host.get_for_window(&id, window.label())?;
    let integration = live
        .shell_integration
        .as_ref()
        .ok_or("This terminal has no opted-in shell integration")?;
    emit_shell_event(
        &app,
        window.label(),
        integration
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .dismiss(&id),
    );
    Ok(())
}

/// Merges what `rx` delivers into few emits, in order. The first chunk after a
/// quiet spell goes out at once (a keystroke echo); otherwise a batch waits
/// until `window` has passed since the last emit, which bounds emits to
/// 1/`window` per second, or until it holds `cap` bytes. Returns after the
/// channel closes and the last bytes are emitted.
#[cfg(any(windows, test))]
fn coalesce_chunks<F: FnMut(&[u8])>(
    rx: &std::sync::mpsc::Receiver<Vec<u8>>,
    window: Duration,
    cap: usize,
    mut emit: F,
) {
    use std::sync::mpsc::{RecvTimeoutError, TryRecvError};

    let mut last_emit: Option<Instant> = None;
    while let Ok(first) = rx.recv() {
        let mut acc = first;
        let deadline = last_emit.map(|at| at + window);
        let mut closed = false;
        while acc.len() < cap && !closed {
            // Whatever already queued is free to take.
            match rx.try_recv() {
                Ok(chunk) => {
                    acc.extend_from_slice(&chunk);
                    continue;
                }
                Err(TryRecvError::Disconnected) => {
                    closed = true;
                    continue;
                }
                Err(TryRecvError::Empty) => {}
            }
            let Some(wait) = deadline.map(|at| at.saturating_duration_since(Instant::now())) else {
                break;
            };
            if wait.is_zero() {
                break;
            }
            match rx.recv_timeout(wait) {
                Ok(chunk) => acc.extend_from_slice(&chunk),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => closed = true,
            }
        }
        emit(&acc);
        last_emit = Some(Instant::now());
        if closed {
            return;
        }
    }
}

/// Hands writes to a thread of its own, so a child that stops reading its
/// input stalls that thread and not the caller. Writes keep the order they
/// were queued in; the thread ends when this is dropped or a write fails (the
/// next write then reports the closed terminal).
struct QueuedWriter {
    tx: std::sync::mpsc::SyncSender<Vec<u8>>,
}

impl QueuedWriter {
    fn spawn(mut inner: Box<dyn Write + Send>) -> Self {
        let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(WRITE_QUEUE_LEN);
        thread::spawn(move || {
            while let Ok(bytes) = rx.recv() {
                if inner.write_all(&bytes).and_then(|_| inner.flush()).is_err() {
                    break;
                }
            }
        });
        Self { tx }
    }
}

impl Write for QueuedWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        use std::io::{Error, ErrorKind};
        use std::sync::mpsc::TrySendError;
        match self.tx.try_send(buf.to_vec()) {
            Ok(()) => Ok(buf.len()),
            Err(TrySendError::Full(_)) => Err(Error::new(
                ErrorKind::WouldBlock,
                "terminal input is backed up",
            )),
            Err(TrySendError::Disconnected(_)) => Err(Error::new(
                ErrorKind::BrokenPipe,
                "terminal input is closed",
            )),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(unix)]
fn pty_should_flush(buffered: usize, since: Duration) -> bool {
    buffered >= READ_CHUNK || since >= PTY_COALESCE
}

#[cfg(unix)]
fn wait_readable(fd: i32, timeout: Duration) -> bool {
    if timeout.is_zero() {
        return false;
    }
    let mut pollfd = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    let ms = timeout.as_millis().min(i32::MAX as u128) as i32;
    unsafe { libc::poll(&mut pollfd, 1, ms) > 0 }
}

#[cfg(unix)]
fn foreground_label(master_fd: i32, shell_pid: u32) -> Option<String> {
    let mut pgrp: libc::pid_t = 0;
    if unsafe { libc::ioctl(master_fd, libc::TIOCGPGRP, &mut pgrp) } != 0 {
        return None;
    }
    let pid = pgrp;
    // An idle shell owns the foreground; settle that before any process lookup.
    if pid <= 0 || pid == shell_pid as i32 {
        return None;
    }
    let label = process_label(pid)?;
    if is_shell_name(&label) {
        return None;
    }
    Some(label)
}

#[cfg(unix)]
fn process_label(pid: i32) -> Option<String> {
    #[cfg(target_os = "linux")]
    if let Some(label) = proc_cmdline_label(pid) {
        return Some(label);
    }
    #[cfg(target_os = "macos")]
    if let Some(label) = sysctl_args_label(pid) {
        return Some(label);
    }
    ps_label(pid)
}

/// macOS argv without forking `ps` for every visible terminal's status poll.
/// Read fresh on every lookup, like `/proc` on Linux.
#[cfg(target_os = "macos")]
fn sysctl_args_label(pid: i32) -> Option<String> {
    let mut argmax: libc::c_int = 0;
    let mut size = std::mem::size_of::<libc::c_int>();
    let mut mib = [libc::CTL_KERN, libc::KERN_ARGMAX];
    let sized = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            (&mut argmax as *mut libc::c_int).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if sized != 0 || argmax <= 0 {
        return None;
    }
    let mut buffer = vec![0_u8; argmax as usize];
    let mut size = buffer.len();
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let read = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            buffer.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if read != 0 {
        return None;
    }
    buffer.truncate(size);
    let args = procargs2_argv(&buffer)?;
    command_label(args.join(" ").trim())
}

/// `KERN_PROCARGS2` layout: argc, the executable path, NUL padding, then argv.
#[cfg(any(target_os = "macos", test))]
fn procargs2_argv(buffer: &[u8]) -> Option<Vec<String>> {
    let argc = i32::from_ne_bytes(buffer.get(..4)?.try_into().ok()?);
    if argc <= 0 {
        return None;
    }
    let rest = &buffer[4..];
    let mut cursor = &rest[rest.iter().position(|byte| *byte == 0)?..];
    while let [0, tail @ ..] = cursor {
        cursor = tail;
    }
    let args: Vec<String> = cursor
        .split(|byte| *byte == 0)
        .take(argc as usize)
        .map(|arg| String::from_utf8_lossy(arg).into_owned())
        .collect();
    (!args.is_empty()).then_some(args)
}

/// Read fresh argv on every lookup: exec can change it without changing the PID,
/// and reattachment must not retain a label from a previous foreground job.
#[cfg(target_os = "linux")]
fn proc_cmdline_label(pid: i32) -> Option<String> {
    let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let args = String::from_utf8_lossy(&raw).replace('\0', " ");
    command_label(args.trim())
}

#[cfg(unix)]
fn ps_label(pid: i32) -> Option<String> {
    use std::process::Command;
    let output = Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "args="])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let args = raw.trim();
    if args.is_empty() {
        return None;
    }
    command_label(args)
}

#[cfg(unix)]
fn command_label(args: &str) -> Option<String> {
    let parts: Vec<&str> = args.split_whitespace().collect();
    if parts.is_empty() {
        return None;
    }
    let exe = parts[0];
    let base = std::path::Path::new(exe)
        .file_name()
        .and_then(|name| name.to_str())?;
    if is_interpreter(base) {
        for part in parts.iter().skip(1) {
            if part.starts_with('-') {
                continue;
            }
            let name = std::path::Path::new(part)
                .file_name()
                .and_then(|name| name.to_str())?;
            if !name.starts_with('-') {
                return Some(name.to_string());
            }
        }
    }
    Some(base.to_string())
}

#[cfg(unix)]
fn is_interpreter(name: &str) -> bool {
    matches!(
        name,
        "node" | "nodejs" | "python" | "python3" | "ruby" | "deno" | "bun"
    )
}

#[cfg(unix)]
fn is_shell_name(name: &str) -> bool {
    matches!(
        name,
        "zsh" | "bash" | "sh" | "fish" | "nu" | "dash" | "ksh" | "tcsh" | "zsh5"
    )
}

#[cfg(all(test, unix))]
mod label_tests {
    use super::*;

    #[test]
    fn command_label_prefers_cli_over_interpreter() {
        assert_eq!(
            command_label("node /usr/local/bin/npm run build"),
            Some("npm".into())
        );
        assert_eq!(command_label("cargo build"), Some("cargo".into()));
    }

    #[test]
    fn shell_names_are_ignored() {
        assert!(is_shell_name("zsh"));
        assert!(!is_shell_name("npm"));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn login_args_for_common_shells() {
        assert_eq!(login_args("/bin/zsh"), &["-l"]);
        assert_eq!(login_args("/bin/bash"), &["-l"]);
        assert_eq!(login_args("/usr/bin/fish"), &["-l"]);
        assert_eq!(login_args("/usr/local/bin/nu"), &[] as &[&str]);
    }

    #[test]
    fn pty_flush_waits_for_a_full_chunk_or_the_coalesce_window() {
        assert!(!pty_should_flush(1, Duration::from_millis(1)));
        assert!(pty_should_flush(READ_CHUNK, Duration::from_millis(1)));
        assert!(pty_should_flush(1, PTY_COALESCE));
    }

    fn fake_pty(pid: u32, owner: &str) -> Arc<LivePty> {
        Arc::new(LivePty {
            _jump_config: None,
            _http_proxy: None,
            ssh_identity: None,
            shell_integration: None,
            cwd: std::path::PathBuf::from("/test"),
            completion_shell: None,
            writer: Mutex::new(Box::new(std::io::sink())),
            master_fd: std::fs::File::open("/dev/null").unwrap(),
            child: None,
            pid,
            owner: Arc::new(Mutex::new(owner.to_string())),
            output: Arc::default(),
        })
    }

    #[test]
    fn master_descriptor_stays_owned_until_last_operation_finishes() {
        use std::os::fd::AsRawFd;
        let host = PtyHost::new();
        let live = fake_pty(42, "owner");
        let operation = Arc::clone(&live);
        let fd = live.master_fd.as_raw_fd();
        host.insert("held".to_string(), live);
        drop(host.remove_if_pid("held", 42).unwrap());
        assert_ne!(unsafe { libc::fcntl(fd, libc::F_GETFD) }, -1);
        assert_eq!(operation.master_fd.as_raw_fd(), fd);
        drop(operation);
    }

    #[test]
    fn kill_window_reaps_only_that_windows_terminals() {
        let host = PtyHost::new();
        // pid 0 keeps the reap from signalling anything real.
        host.insert("a".into(), fake_pty(0, "main"));
        host.insert("b".into(), fake_pty(0, "window-2"));
        host.kill_window("main");
        assert!(host.get("a").is_none());
        assert!(host.get("b").is_some());
    }

    #[test]
    fn a_reattached_terminal_follows_its_new_window() {
        let host = PtyHost::new();
        host.insert("a".into(), fake_pty(0, "main"));
        assert!(host.reattach("missing", "window-2", 80, 24).is_none());
        // The fake has no real fd, so the resize fails, but the handoff holds.
        assert!(host.reattach("a", "window-2", 80, 24).is_some());
        host.kill_window("main");
        assert!(host.get("a").is_some());
        host.kill_window("window-2");
        assert!(host.get("a").is_none());
    }

    #[test]
    fn join_reapers_waits_for_pending_window_reaps() {
        let host = PtyHost::new();
        let (tx, rx) = std::sync::mpsc::channel();
        host.track_reaper(thread::spawn(move || {
            thread::sleep(Duration::from_millis(50));
            tx.send(()).unwrap();
        }));
        host.join_reapers();
        assert!(rx.try_recv().is_ok());
    }

    #[test]
    fn remove_if_pid_ignores_a_replaced_session() {
        let host = PtyHost::new();
        host.insert("term".into(), fake_pty(42, "main"));
        assert!(host.remove_if_pid("term", 7).is_none());
        assert!(host.get("term").is_some());
        assert!(host.remove_if_pid("term", 42).is_some());
        assert!(host.get("term").is_none());
    }

    // The wait thread retires its child even when `wait()` failed, so the
    // removal must not depend on the exit status: it is keyed by child identity.
    #[test]
    fn remove_if_child_retires_the_child_it_was_given() {
        let host = PtyHost::new();
        let child = Arc::new(unix_child::UnixChild::new(
            std::process::Command::new("true").spawn().unwrap(),
        ));
        let other = Arc::new(unix_child::UnixChild::new(
            std::process::Command::new("true").spawn().unwrap(),
        ));
        let mut live = fake_pty(0, "main");
        Arc::get_mut(&mut live).unwrap().child = Some(child.clone());
        host.insert("term".into(), live);
        assert!(host.remove_if_child("term", &other).is_none());
        assert!(host.get("term").is_some());
        assert!(host.remove_if_child("term", &child).is_some());
        assert!(host.get("term").is_none());
    }

    #[test]
    fn terminal_output_follows_transfer_but_not_a_replacement() {
        let host = PtyHost::new();
        let live = fake_pty(0, "main");
        let source = live.owner.clone();
        host.insert("term".into(), live.clone());
        live.set_owner("window-2");
        assert_eq!(
            host.output_owner("term", &source).as_deref(),
            Some("window-2")
        );
        host.remove_for_window("term", "main").unwrap();
        assert_eq!(
            host.output_owner("term", &source).as_deref(),
            Some("window-2")
        );
        // Even a reused/missing pid does not make a replacement the same shell.
        host.insert("term".into(), fake_pty(0, "window-3"));
        assert!(host.output_owner("term", &source).is_none());
    }
}

#[cfg(test)]
mod coalesce_tests;

#[cfg(all(test, any(unix, windows)))]
mod removal_lease_tests;

#[cfg(test)]
mod queued_writer_tests {
    #[test]
    fn explicit_powershell_integration_uses_shared_factory_without_spawning() {
        let host = super::PtyHost::new();
        assert!(super::integration_for_spawn(&host, "raw", "main", None)
            .unwrap()
            .is_none());
        let integration = super::integration_for_spawn(&host, "fresh", "main", Some("powershell"))
            .unwrap()
            .unwrap();
        assert_eq!(integration.lock().unwrap().shell_mode(), "powershell");
        assert!(host.get("fresh").is_none());
        assert!(super::integration_for_spawn(&host, "fresh", "main", Some("unknown")).is_err());
    }
    use super::*;
    use std::sync::mpsc::channel;

    struct Capture(std::sync::mpsc::Sender<Vec<u8>>);

    impl Write for Capture {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.send(buf.to_vec()).unwrap();
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn ssh_terminal_identity_isolation_and_raw_input_are_preserved() {
        let (tx, rx) = channel();
        #[cfg(windows)]
        let pair = portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize::default())
            .unwrap();
        let live = Arc::new(LivePty {
            _jump_config: None,
            _http_proxy: None,
            ssh_identity: Some("server:user:endpoint".into()),
            shell_integration: None,
            cwd: std::env::temp_dir(),
            completion_shell: None,
            writer: Mutex::new(Box::new(QueuedWriter::spawn(Box::new(Capture(tx))))),
            #[cfg(unix)]
            master_fd: std::fs::File::open("/dev/null").unwrap(),
            #[cfg(unix)]
            child: None,
            #[cfg(windows)]
            master: Mutex::new(pair.master),
            pid: 0,
            owner: Arc::new(Mutex::new("main".into())),
            output: Arc::default(),
        });
        assert!(ensure_identity(Some(&live), None).is_err());
        assert!(ensure_identity(Some(&live), Some("another-server:user:endpoint")).is_err());
        assert!(ensure_identity(Some(&live), Some("server:user:endpoint")).is_ok());
        let host = PtyHost::new();
        host.insert("ssh".into(), live.clone());
        assert_eq!(
            host.conversation_list(&live.cwd)["terminals"],
            serde_json::json!([])
        );
        assert!(!host.has_working_dir(&live.cwd));
        assert!(host
            .conversation_write(&live.cwd, "ssh", "echo secret\n")
            .is_err());
        assert!(host.get_for_window("ssh", "main").is_ok());
        assert!(host.get_for_window("ssh", "other-window").is_err());
        assert!(host.remove_for_window("ssh", "other-window").is_err());
        assert!(host.get("ssh").is_some());
        // The transport never interprets arrows, shell completion, reverse
        // search, interrupt, bracketed multiline paste, Unicode or IME text.
        let bytes = "\x1b[A\x1b[B\t\x12\x03\x1b[200~echo α\n日本語\x1b[201~".as_bytes();
        live.writer.lock().unwrap().write_all(bytes).unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), bytes);
        host.kill_for_window("other-window");
        assert!(host.get("ssh").is_some());
        host.kill_for_window("main");
        assert!(host.get("ssh").is_none());
    }

    #[test]
    fn ssh_output_never_falls_back_to_global_delivery() {
        assert!(!allow_broadcast_fallback(true));
        assert!(allow_broadcast_fallback(false));
    }

    #[test]
    fn shell_writer_gate_orders_requests_without_blocking_output_state() {
        struct BlockingWriter {
            entered: std::sync::mpsc::Sender<()>,
            release: std::sync::mpsc::Receiver<()>,
        }
        impl Write for BlockingWriter {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.entered.send(()).unwrap();
                self.release.recv().unwrap();
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let (entered_tx, entered_rx) = channel();
        let (release_tx, release_rx) = channel();
        #[cfg(windows)]
        let pair = portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize::default())
            .unwrap();
        let state = Arc::new(Mutex::new(
            crate::ssh_shell_integration::ShellIntegration::new(),
        ));
        let live = Arc::new(LivePty {
            _jump_config: None,
            _http_proxy: None,
            ssh_identity: Some("fixture".into()),
            shell_integration: Some(state.clone()),
            cwd: std::env::temp_dir(),
            completion_shell: None,
            writer: Mutex::new(Box::new(BlockingWriter {
                entered: entered_tx,
                release: release_rx,
            })),
            #[cfg(unix)]
            master_fd: std::fs::File::open("/dev/null").unwrap(),
            #[cfg(unix)]
            child: None,
            #[cfg(windows)]
            master: Mutex::new(pair.master),
            pid: 0,
            owner: Arc::new(Mutex::new("main".into())),
            output: Arc::default(),
        });
        let input = live.clone();
        let writing = thread::spawn(move || write_shell_input(&input, "fixture", "x", |_| {}));
        entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        // Output state must remain available even when the child stops reading.
        assert!(state.try_lock().is_ok());
        let request = live.clone();
        let (done_tx, done_rx) = channel();
        let requesting = thread::spawn(move || {
            let result = request_shell_snapshot(&request, "fixture", "reviewed", |_| {});
            done_tx.send(()).unwrap();
            result
        });
        assert!(
            done_rx.recv_timeout(Duration::from_millis(50)).is_err(),
            "request may not race ahead of raw input enqueue"
        );
        release_tx.send(()).unwrap();
        writing.join().unwrap().unwrap();
        assert!(requesting.join().unwrap().is_err());
    }

    #[test]
    fn private_key_generation_refuses_existing_key_or_public_file() {
        let root = std::env::temp_dir().join(format!("bycoda-key-path-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let key = root.join("test_key");
        assert!(validate_new_key_path(&key).is_ok());
        assert!(validate_new_key_path(std::path::Path::new("relative_key")).is_err());
        std::fs::write(&key, b"test-only existing file").unwrap();
        assert!(validate_new_key_path(&key).is_err());
        std::fs::remove_file(&key).unwrap();
        let public = root.join("test_key.pub");
        std::fs::write(&public, b"test-only public metadata").unwrap();
        assert!(validate_new_key_path(&key).is_err());
        std::fs::remove_file(&public).unwrap();
        std::fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn conversation_terminal_access_is_project_scoped_and_writes_exact_bytes() {
        let host = PtyHost::new();
        let root = std::env::temp_dir().join("bycoda-conversation-pty-test");
        let (tx, rx) = channel();
        #[cfg(windows)]
        let pair = portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        host.insert(
            "project-terminal".into(),
            Arc::new(LivePty {
                _jump_config: None,
                _http_proxy: None,
                ssh_identity: None,
                shell_integration: None,
                cwd: root.join("subdir"),
                completion_shell: None,
                writer: Mutex::new(Box::new(Capture(tx))),
                #[cfg(unix)]
                master_fd: std::fs::File::open("/dev/null").unwrap(),
                #[cfg(unix)]
                child: None,
                #[cfg(windows)]
                master: Mutex::new(pair.master),
                pid: 0,
                owner: Arc::new(Mutex::new("main".into())),
                output: Arc::default(),
            }),
        );
        assert_eq!(
            host.conversation_list(&root)["terminals"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            host.conversation_list(&root.with_extension("other"))["terminals"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert!(host
            .conversation_write(&root.with_extension("other"), "project-terminal", "pwd\n")
            .is_err());
        assert!(host.conversation_write(&root, "missing", "pwd\n").is_err());
        assert!(host
            .conversation_write(&root, "project-terminal", "")
            .is_err());
        host.conversation_write(&root, "project-terminal", "pwd\n\u{3}")
            .unwrap();
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(1)).unwrap(),
            b"pwd\n\x03"
        );
    }

    #[test]
    fn queued_writes_reach_the_terminal_in_order() {
        let (tx, rx) = channel();
        let mut writer = QueuedWriter::spawn(Box::new(Capture(tx)));
        for i in 0..50_u8 {
            writer.write_all(&[i]).unwrap();
        }
        for i in 0..50_u8 {
            assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), vec![i]);
        }
    }

    #[test]
    fn a_stuck_child_never_blocks_the_caller() {
        struct Stuck {
            entered: Option<std::sync::mpsc::Sender<()>>,
            release: std::sync::mpsc::Receiver<()>,
        }
        impl Write for Stuck {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                if let Some(entered) = self.entered.take() {
                    let _ = entered.send(());
                }
                self.release.recv().map_err(|_| {
                    std::io::Error::new(std::io::ErrorKind::BrokenPipe, "fixture released")
                })?;
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let (entered_tx, entered_rx) = channel();
        let (release_tx, release_rx) = channel();
        let mut writer = QueuedWriter::spawn(Box::new(Stuck {
            entered: Some(entered_tx),
            release: release_rx,
        }));
        writer.write_all(b"first").unwrap();
        entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        // The worker is now blocked until this scope releases it, independently
        // of scheduler load or how a platform implements timed sleeps.
        let started = Instant::now();
        for _ in 0..WRITE_QUEUE_LEN {
            writer.write_all(b"x").unwrap();
        }
        let error = writer.write_all(b"overflow").unwrap_err();
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(error.kind(), std::io::ErrorKind::WouldBlock);
        drop(release_tx);
    }
}
