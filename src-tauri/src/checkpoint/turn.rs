//! Workspace boundaries complement structured-edit ownership, including shell edits.
use super::*;
use std::collections::HashMap;
use std::sync::{Condvar, PoisonError};
#[path = "active_sessions.rs"]
pub(super) mod active_sessions;
#[path = "leases.rs"]
pub(super) mod leases;
#[path = "turn_paths.rs"]
mod turn_paths;

/// File metadata is still checked for legacy/mixed-version peers that do not
/// publish a lease. Only changed payloads need reopening and JSON parsing.
#[derive(Default)]
pub(super) struct ActiveTurnIndex {
    fingerprints: LockMap<String, String>,
    legacy: BTreeMap<String, String>,
    #[cfg(test)]
    pub(super) payload_reads: usize,
    #[cfg(test)]
    pub(super) metadata_checks: usize,
}

#[cfg(unix)]
fn turn_fingerprint(path: &Path) -> Result<Option<String>, String> {
    use std::os::unix::fs::MetadataExt;
    let meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Cannot read checkpoint metadata {}: {error}",
                path.display()
            ))
        }
    };
    Ok(Some(format!(
        "{}:{}:{}:{}:{}:{}:{}",
        meta.dev(),
        meta.ino(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec(),
        meta.len()
    )))
}

#[cfg(windows)]
fn turn_fingerprint(path: &Path) -> Result<Option<String>, String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FileBasicInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FILE_READ_ATTRIBUTES,
    };
    // Metadata-only access supplies the volume/file ID, not just size/mtime.
    // A replacement retaining timestamps must still invalidate the cache.
    let file = match std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Cannot read checkpoint metadata {}: {error}",
                path.display()
            ))
        }
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe {
        GetFileInformationByHandle(file.as_raw_handle() as _, std::ptr::addr_of_mut!(info))
    } == 0
    {
        return Err(format!(
            "Cannot read checkpoint metadata {}: {}",
            path.display(),
            std::io::Error::last_os_error()
        ));
    }
    let mut basic = FILE_BASIC_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as _,
            FileBasicInfo,
            std::ptr::addr_of_mut!(basic).cast(),
            std::mem::size_of::<FILE_BASIC_INFO>() as u32,
        )
    } == 0
        || basic.ChangeTime <= 0
    {
        // Filesystems without a reliable change stamp keep the original
        // read/parse verification; a preserved mtime is not proof of no edit.
        return Ok(Some(format!("uncached:{}", uuid::Uuid::new_v4())));
    }
    // Windows can coalesce rapid writes into one change-time tick. In-place
    // legacy writers may also restore the mtime, leaving every metadata field
    // equal. Verify recent records until the timestamp has safely settled;
    // archived records still take the metadata-only path.
    let now_ticks = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos()
        / 100
        + 116_444_736_000_000_000;
    if now_ticks.saturating_sub(basic.ChangeTime as u128) <= 20_000_000 {
        return Ok(Some(format!("uncached:{}", uuid::Uuid::new_v4())));
    }
    Ok(Some(format!(
        "{}:{}:{}:{}:{}:{}:{}:{}",
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        info.ftLastWriteTime.dwHighDateTime,
        info.ftLastWriteTime.dwLowDateTime,
        info.nFileSizeHigh,
        info.nFileSizeLow,
        basic.ChangeTime
    )))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Turn {
    id: String,
    cwd: String,
    before: Option<String>,
    head: Option<String>,
    active: bool,
    shared: bool,
    error: Option<String>,
    #[serde(default)]
    prepared_before: BTreeSet<String>,
    #[serde(default)]
    dirty_before: BTreeMap<String, SnapshotKind>,
    #[serde(default)]
    captured: BTreeSet<String>,
}

fn read_turn(dir: &Path) -> Result<Option<Turn>, String> {
    match std::fs::read(dir.join("turn.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| e.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!(
            "Cannot read checkpoint {}: {error}",
            dir.join("turn.json").display()
        )),
    }
}
pub(super) fn has_recorded_turn(dir: &Path) -> Result<bool, String> {
    Ok(read_turn(dir)?.is_some())
}
fn save_turn(dir: &Path, turn: &Turn) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if turn.active {
        // Indexed before the record exists, so recovery can never miss it.
        active_sessions::mark(dir)?;
    }
    let tmp = dir.join("turn.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(turn).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    std::fs::rename(tmp, dir.join("turn.json")).map_err(|e| e.to_string())?;
    if !turn.active {
        active_sessions::clear(dir);
    }
    Ok(())
}
pub(super) fn record_structured_capture(dir: &Path, paths: &[String]) -> Result<(), String> {
    if let Some(mut turn) = read_turn(dir)?.filter(|t| t.active) {
        turn.captured.extend(paths.iter().cloned());
        save_turn(dir, &turn)?;
    }
    Ok(())
}
fn head(root: &Path) -> Option<String> {
    git_output(root, &["rev-parse", "--verify", "HEAD"])
        .map(|v| String::from_utf8_lossy(&v).trim().to_owned())
}
#[cfg(test)]
thread_local! {
    /// Git processes this module started on the current thread.
    pub(super) static GIT_SPAWNS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
fn count_spawn() {
    #[cfg(test)]
    GIT_SPAWNS.with(|count| count.set(count.get() + 1));
}
fn output(root: &Path, args: &[&str], index: Option<&Path>) -> Result<Vec<u8>, String> {
    count_spawn();
    let mut command = git_cmd();
    command.current_dir(root).args(args);
    command.env("GIT_LITERAL_PATHSPECS", "1");
    if let Some(index) = index {
        command.env("GIT_INDEX_FILE", index);
    }
    let out = git_cmd_output(&mut command).map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    Ok(out.stdout)
}
/// `ls-tree -l` headers (mode, type, object, size) of `paths` in `treeish`,
/// keyed by their cwd-relative names: one `ls-tree` per argument-length chunk
/// instead of one per path. `-t` keeps a directory's own entry when a deeper
/// path is asked for too, as a per-path call would show it.
fn tree_entries(
    root: &Path,
    treeish: &str,
    paths: &[&str],
) -> Result<HashMap<String, String>, String> {
    let wanted: HashSet<&str> = paths.iter().copied().collect();
    let mut entries = HashMap::new();
    for chunk in path_chunks(paths) {
        let mut args = vec!["ls-tree", "-t", "-l", "-z", treeish, "--"];
        args.extend_from_slice(chunk);
        for record in output(root, &args, None)?
            .split(|b| *b == 0)
            .filter(|r| !r.is_empty())
        {
            let Some(tab) = record.iter().position(|b| *b == b'\t') else {
                continue;
            };
            if let Ok(name) = std::str::from_utf8(&record[tab + 1..]) {
                if wanted.contains(name) {
                    let header = String::from_utf8_lossy(&record[..tab]).into_owned();
                    entries.insert(name.to_owned(), header);
                }
            }
        }
    }
    Ok(entries)
}
/// Worktree-form blob contents (`cat-file --filters`) read through one
/// `cat-file --batch --filters` process, started on first use.
struct FilteredBlobs<'a> {
    root: &'a Path,
    batch: Option<BlobBatch>,
}
impl<'a> FilteredBlobs<'a> {
    fn new(root: &'a Path) -> Self {
        Self { root, batch: None }
    }
    /// `path` is the attribute path, as `cat-file --filters --path=<path>`.
    fn read(&mut self, oid: &str, path: &str) -> Result<Vec<u8>, String> {
        // Batch input is one line per request and Git trims the blanks that
        // separate the path, so such names keep their own process.
        if path.starts_with([' ', '\t']) || path.contains(['\n', '\r']) {
            let path = format!("--path={path}");
            return output(self.root, &["cat-file", "--filters", &path, oid], None);
        }
        let batch = match &mut self.batch {
            Some(batch) => batch,
            None => self.batch.insert(BlobBatch::start(self.root)?),
        };
        let result = batch.read(oid, path);
        if result.is_err() {
            self.batch = None;
        }
        result
    }
}
/// The reply header carries the unfiltered size, so it cannot frame filtered
/// contents. Each read is followed by a lookup of a name that cannot exist;
/// its `<name> missing` line marks where the contents end.
struct BlobBatch {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    stdout: std::sync::mpsc::Receiver<Vec<u8>>,
    stderr: std::sync::mpsc::Receiver<Vec<u8>>,
    buffer: Vec<u8>,
    marker: String,
    end: Vec<u8>,
    _reservation: crate::worktree_lifecycle::Reservation<'static>,
}
impl BlobBatch {
    fn start(root: &Path) -> Result<Self, String> {
        use std::io::Read;
        use std::process::Stdio;
        let reservation = crate::worktree_lifecycle::reserve_spawn(root)?;
        count_spawn();
        let mut child = git_cmd()
            .current_dir(root)
            .args(["cat-file", "--batch", "--filters"])
            .env("GIT_LITERAL_PATHSPECS", "1")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let (Some(stdin), Some(mut stdout), Some(mut stderr)) = (stdin, stdout, stderr) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Missing Git pipes".into());
        };
        // Drained on their own threads so a reply never waits on a full pipe
        // and a read can give up at its deadline.
        let (out_sender, out_receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut chunk = vec![0; 64 * 1024];
            while let Ok(read @ 1..) = stdout.read(&mut chunk) {
                if out_sender.send(chunk[..read].to_vec()).is_err() {
                    break;
                }
            }
        });
        let (err_sender, err_receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut text = Vec::new();
            let _ = stderr.read_to_end(&mut text);
            let _ = err_sender.send(text);
        });
        // Not hexadecimal and without `-g`, so Git cannot read it as an object.
        let marker = format!("bycoda-checkpoint-end-{}", uuid::Uuid::new_v4().simple());
        Ok(Self {
            child,
            stdin,
            stdout: out_receiver,
            stderr: err_receiver,
            buffer: Vec::new(),
            end: format!("\n{marker} missing\n").into_bytes(),
            marker,
            _reservation: reservation,
        })
    }
    fn read(&mut self, oid: &str, path: &str) -> Result<Vec<u8>, String> {
        use std::io::Write;
        use std::sync::mpsc::RecvTimeoutError;
        let request = format!("{oid} {path}\n{}\n", self.marker);
        if let Err(error) = self
            .stdin
            .write_all(request.as_bytes())
            .and_then(|()| self.stdin.flush())
        {
            return Err(self.failure(error.to_string()));
        }
        let deadline = Instant::now() + crate::fs::GIT_LOCAL_TIMEOUT;
        // Git answers nothing past the marker before the next request.
        while !self.buffer.ends_with(&self.end) {
            match self
                .stdout
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            {
                Ok(chunk) => self.buffer.extend_from_slice(&chunk),
                Err(RecvTimeoutError::Timeout) => {
                    return Err(format!(
                        "git did not finish within {} minutes and was stopped",
                        crate::fs::GIT_LOCAL_TIMEOUT.as_secs() / 60
                    ))
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(self.failure("Git stopped reading checkpoint files".into()))
                }
            }
        }
        let mut reply = std::mem::take(&mut self.buffer);
        reply.truncate(reply.len() - self.end.len());
        match reply.iter().position(|b| *b == b'\n') {
            Some(header) => Ok(reply.split_off(header + 1)),
            // `<object> missing` or `ambiguous`: a single read fails as well.
            None => Err(String::from_utf8_lossy(&reply).into_owned()),
        }
    }
    fn failure(&mut self, fallback: String) -> String {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let stderr = self
            .stderr
            .recv_timeout(std::time::Duration::from_secs(1))
            .unwrap_or_default();
        let stderr = String::from_utf8_lossy(&stderr).trim().to_owned();
        if stderr.is_empty() {
            fallback
        } else {
            stderr
        }
    }
}
impl Drop for BlobBatch {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
/// Starts the private snapshot index from a copy of the real one, so `add -A`
/// trusts its stat cache and hashes only changed files instead of the whole
/// worktree. `read-tree -m HEAD` then resets the contents to HEAD exactly as a
/// fresh `read-tree HEAD` would. Not used when an entry is assume-unchanged or
/// skip-worktree (`add -A` would trust it blindly), with a split index, or when
/// the real index cannot be merged (conflicts); the caller starts fresh.
fn seed_index(root: &Path, index: &Path, real: &Path) -> bool {
    let Some(listing) = git_output(root, &["ls-files", "-v", "-z"]) else {
        return false;
    };
    // `ls-files -v` tags assume-unchanged entries in lower case, skip-worktree as S.
    if listing.split(|b| *b == 0).any(|entry| {
        entry
            .first()
            .is_some_and(|tag| tag.is_ascii_lowercase() || *tag == b'S')
    }) {
        return false;
    }
    std::fs::copy(real, index).is_ok()
        && keep_index_timestamp(real, index)
        && output(root, &["read-tree", "-m", "HEAD"], Some(index)).is_ok()
}

/// Gives the copy the real index's modification time: git treats entries
/// modified at or after it as racily clean and re-hashes them. A copy stamped
/// "now" would let a same-size edit within the timestamp granularity pass.
fn keep_index_timestamp(real: &Path, index: &Path) -> bool {
    let Ok(modified) = std::fs::metadata(real).and_then(|meta| meta.modified()) else {
        return false;
    };
    std::fs::OpenOptions::new()
        .write(true)
        .open(index)
        .and_then(|file| file.set_modified(modified))
        .is_ok()
}

fn checkpoint_ref_prefix(dir: &Path) -> Result<String, String> {
    let session = dir
        .file_name()
        .ok_or("Invalid checkpoint directory")?
        .to_string_lossy();
    Ok(format!("refs/bycoda/checkpoints/{session}/"))
}

/// Deletes this session's checkpoint refs in `root`, except those under `keep`.
/// A ref only protects a turn's baseline tree from GC until `finish_turn` has
/// copied what it needs, so the latest turn's is the only one worth keeping.
fn drop_checkpoint_refs(root: &Path, prefix: &str, keep: Option<&str>) {
    let Some(listing) = git_output(root, &["for-each-ref", "--format=%(refname)", prefix]) else {
        return;
    };
    for name in String::from_utf8_lossy(&listing).lines() {
        if name.is_empty() || keep.is_some_and(|keep| name.starts_with(keep)) {
            continue;
        }
        let _ = output(root, &["update-ref", "-d", name], None);
    }
}

/// `protect` keeps the tree reachable by a ref: the turn's baseline must survive
/// GC until `finish_turn` reads it; the finishing tree is only read right away.
fn tree(root: &Path, dir: &Path, id: &str, phase: &str, protect: bool) -> Result<String, String> {
    // One read for both settings; `--get-regexp` lower-cases the keys.
    let config = git_output(
        root,
        &[
            "config",
            "--bool",
            "--get-regexp",
            r"^core\.(sparsecheckout|splitindex)$",
        ],
    )
    .map(|v| String::from_utf8_lossy(&v).into_owned())
    .unwrap_or_default();
    let enabled = |key: &str| config.lines().any(|line| line == format!("{key} true"));
    if enabled("core.sparsecheckout") {
        return Err("Workspace checkpoints are unavailable for sparse checkouts".into());
    }
    let index = dir.join(format!("index-{}", uuid::Uuid::new_v4()));
    let result = (|| {
        // The real index's path and HEAD in one call; it fails without a commit.
        let located = git_output(
            root,
            &["rev-parse", "--git-path", "index", "--verify", "HEAD"],
        )
        .and_then(|v| {
            let text = String::from_utf8_lossy(&v).into_owned();
            text.lines().next().map(|line| root.join(line.trim()))
        });
        let has_head = located.is_some() || head(root).is_some();
        let seeded = !enabled("core.splitindex")
            && located
                .as_deref()
                .is_some_and(|real| seed_index(root, &index, real));
        if !seeded {
            let _ = std::fs::remove_file(&index);
            let initial = if has_head { "HEAD" } else { "--empty" };
            output(root, &["read-tree", initial], Some(&index))?;
        }
        output(root, &["add", "-A", "--", "."], Some(&index))?;
        let tree = String::from_utf8(output(root, &["write-tree"], Some(&index))?)
            .map_err(|e| e.to_string())?
            .trim()
            .to_owned();
        // A namespaced tree reference protects snapshot blobs from Git GC. It
        // creates no commit and never touches the real staging index or HEAD.
        if protect {
            let reference = format!("{}{id}/{phase}", checkpoint_ref_prefix(dir)?);
            output(root, &["update-ref", &reference, &tree], None)?;
        }
        Ok(tree)
    })();
    let _ = std::fs::remove_file(&index);
    let _ = std::fs::remove_file(index.with_extension("lock"));
    result
}
fn overlap(a: &str, b: &str) -> bool {
    let normalize = |s: &str| {
        let p = std::fs::canonicalize(s).unwrap_or_else(|_| PathBuf::from(s));
        let s = p.to_string_lossy().replace('\\', "/");
        let s = s
            .strip_prefix("//?/")
            .unwrap_or(&s)
            .trim_end_matches('/')
            .to_owned();
        if cfg!(windows) {
            s.to_lowercase()
        } else {
            s
        }
    };
    let (a, b) = (normalize(a), normalize(b));
    a == b || a.starts_with(&(b.clone() + "/")) || b.starts_with(&(a + "/"))
}
/// Longest a command waits for startup recovery of an overlapping turn.
const RECOVERY_WAIT: std::time::Duration = std::time::Duration::from_secs(60);

/// Session/checkout pairs whose interrupted turn is still being settled by
/// startup recovery. Commands for those pairs wait before taking any gate, since
/// recovery itself needs the gates.
#[derive(Default)]
pub(super) struct RecoveryBarrier {
    pending: Mutex<Vec<(String, String)>>,
    settled: Condvar,
}

/// Holds one barrier entry. Dropping it releases waiters, including during a panic.
pub(super) struct RecoveryTicket {
    barrier: Arc<RecoveryBarrier>,
    session: String,
    cwd: String,
}

impl RecoveryBarrier {
    pub(super) fn register(self: &Arc<Self>, session: &str, cwd: &str) -> RecoveryTicket {
        self.lock().push((session.into(), cwd.into()));
        RecoveryTicket {
            barrier: self.clone(),
            session: session.into(),
            cwd: cwd.into(),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<(String, String)>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn wait(&self, session: &str, cwds: &[&str]) {
        self.wait_for(session, cwds, RECOVERY_WAIT);
    }

    pub(super) fn wait_for(&self, session: &str, cwds: &[&str], timeout: std::time::Duration) {
        let deadline = std::time::Instant::now() + timeout;
        let mut pending = self.lock();
        while blocks(&pending, session, cwds) {
            let Some(remaining) = deadline.checked_duration_since(std::time::Instant::now()) else {
                log::warn!(
                    "Checkpoint recovery for session {session} is still pending after {timeout:?}; continuing"
                );
                return;
            };
            pending = self
                .settled
                .wait_timeout(pending, remaining)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }
}

fn blocks(pending: &[(String, String)], session: &str, cwds: &[&str]) -> bool {
    pending.iter().any(|(pending_session, pending_cwd)| {
        pending_session == session
            || cwds
                .iter()
                .any(|cwd| !cwd.is_empty() && overlap(cwd, pending_cwd))
    })
}

impl Drop for RecoveryTicket {
    fn drop(&mut self) {
        let mut pending = self.barrier.lock();
        if let Some(index) = pending
            .iter()
            .position(|(session, cwd)| *session == self.session && *cwd == self.cwd)
        {
            pending.remove(index);
        }
        drop(pending);
        self.barrier.settled.notify_all();
    }
}

/// False when the marker could not be written, so the index is not complete yet.
fn mark_for_index(dir: &Path) -> bool {
    active_sessions::mark(dir)
        .map_err(|error| log::warn!("Checkpoint active marker was not written: {error}"))
        .is_ok()
}

/// Snapshot of the startup scan. Settling runs git, so it happens in `run`
/// on a background thread, never while the app is starting its UI.
pub(super) struct RecoveryPlan {
    store: CheckpointStore,
    active: Vec<(RecoveryTicket, String, Turn)>,
    /// Marked sessions whose record was not active at scan time.
    stale: Vec<String>,
    /// Turn records the scan opened.
    #[cfg(test)]
    pub(super) records_read: usize,
}

impl RecoveryPlan {
    pub(super) fn run(self) {
        for (ticket, session, turn) in self.active {
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                self.store.exclusive(&session, &[&turn.cwd], |s| {
                    s.finish_checkpoint_turn(&session, &turn.cwd, &turn.id, true)
                })
            }));
            match outcome {
                Ok(Ok(())) => {}
                Ok(Err(error)) => log::error!("Interrupted checkpoint could not settle: {error}"),
                Err(_) => {
                    log::error!("Interrupted checkpoint recovery panicked for session {session}")
                }
            }
            // Released only after settlement, so a waiter never sees "still recording".
            drop(ticket);
        }
        for session in self.stale {
            // A command may have begun a new turn since the scan; the record
            // is re-read under the session gate before its marker is dropped.
            let _ = self.store.exclusive(&session, &[], |s| {
                let dir = s.session_dir(&session);
                // An unreadable record keeps its marker: its state is unknown.
                if read_turn(&dir)?.is_none_or(|turn| !turn.active) {
                    active_sessions::clear(&dir);
                }
                Ok(())
            });
        }
        // A crash between persisting a settled record and releasing its lease
        // leaves the lease behind. Leases are few, so this never walks sessions.
        match leases::native_turns(&self.store.leases) {
            Ok(held) => {
                for (session, turn_id, cwd) in held {
                    // A previous peer may have resurrected this exact settled
                    // lease. Re-read under the session gate before retiring it.
                    let _ = self.store.exclusive(&session, &[&cwd], |s| {
                        if let Some(current) = read_turn(&s.session_dir(&session))? {
                            if !current.active && current.id == turn_id {
                                leases::release(&s.leases, &session, &turn_id)?;
                            }
                        }
                        Ok(())
                    });
                }
            }
            Err(error) => log::warn!("Checkpoint lease recovery skipped: {error}"),
        }
    }
}

impl CheckpointStore {
    /// Refresh review metadata without a Git tree snapshot. Unsafe older aggregate
    /// paths stay blocked individually instead of poisoning every later clean file.
    pub(super) fn begin_checkpoint_turn(
        &self,
        session: &str,
        cwd: &str,
        id: &str,
        user_block_id: &str,
        experimental_exact_git_rewind: bool,
    ) -> Result<(), String> {
        if experimental_exact_git_rewind {
            // The exact path must establish its Git baseline before any same-ID
            // lightweight active record could trigger begin_turn's idempotence.
            self.begin_turn(session, cwd, id)?;
            return self.begin_files_turn(session, cwd, id, user_block_id);
        }
        self.ensure_timed(session, cwd)?;
        let dir = self.session_dir(session);
        let previous = read_turn(&dir)?;
        if previous
            .as_ref()
            .is_some_and(|turn| turn.active && turn.id == id)
        {
            return self.begin_files_turn(session, cwd, id, user_block_id);
        }
        self.retire_resolved_paths(session, cwd)?;
        let root = project_root(cwd)?;
        let current_head = if has_git_marker(&root)? {
            head(&root)
        } else {
            None
        };
        if let Some(old) = previous {
            if old.active || old.shared || old.error.is_some() || old.head != current_head {
                if let Some(mut manifest) = self.load_matching(session, cwd)? {
                    manifest
                        .undo_blocked
                        .extend(manifest.touched.iter().cloned());
                    write_manifest(&dir, &manifest)?;
                }
            }
            if old.active {
                leases::release(&self.leases, session, &old.id)?;
            }
        }
        self.begin_files_turn(session, cwd, id, user_block_id)?;
        save_turn(
            &dir,
            &Turn {
                id: id.into(),
                cwd: cwd.into(),
                before: None,
                head: current_head,
                active: true,
                shared: leases::shared(&self.leases, session, id)?,
                error: None,
                prepared_before: BTreeSet::new(),
                dirty_before: BTreeMap::new(),
                captured: BTreeSet::new(),
            },
        )
    }

    pub(super) fn light_turn_active(&self, session: &str, id: &str) -> Result<bool, String> {
        Ok(read_turn(&self.session_dir(session))?
            .is_some_and(|turn| turn.active && turn.id == id && turn.before.is_none()))
    }

    pub(super) fn settle_light_turn(
        &self,
        session: &str,
        id: &str,
        shared: bool,
    ) -> Result<(), String> {
        let dir = self.session_dir(session);
        if let Some(mut turn) =
            read_turn(&dir)?.filter(|turn| turn.active && turn.id == id && turn.before.is_none())
        {
            turn.shared |= shared;
            turn.active = false;
            save_turn(&dir, &turn)?;
        }
        Ok(())
    }

    pub(super) fn finish_checkpoint_turn(
        &self,
        session: &str,
        cwd: &str,
        id: &str,
        interrupted: bool,
    ) -> Result<(), String> {
        // A failed file-history settle must not leave the review turn recording:
        // settle the review turn regardless, then report the first error.
        let files = self.finish_files_turn(session, cwd, id, interrupted);
        let review = self.finish_turn(session, cwd, id, interrupted);
        files?;
        review
    }

    /// Retire accepted results in the existing manifest, without touching the
    /// working tree or the owner's index. A later edit must get a new baseline.
    pub(super) fn retire_resolved_paths(&self, session_id: &str, cwd: &str) -> Result<(), String> {
        let dir = self.session_dir(session_id);
        let Some(turn) = read_turn(&dir)?.filter(|t| same_cwd(&t.cwd, cwd) && !t.active) else {
            return Ok(());
        };
        let Some(mut manifest) = self.load_matching(session_id, cwd)? else {
            return Ok(());
        };
        if manifest.touched.is_empty() {
            return Ok(());
        }
        let root = project_root(cwd)?;
        let Some(current_head) = head(&root).filter(|h| Some(h) != turn.head.as_ref()) else {
            return Ok(());
        };
        let prefix = output(&root, &["rev-parse", "--show-prefix"], None)?;
        let prefix = String::from_utf8(prefix).map_err(|e| e.to_string())?;
        let mut pending = BTreeSet::new();
        for args in [
            vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--relative",
                "--name-only",
                "-z",
                &current_head,
                "--",
                ".",
            ],
            vec![
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
                "--",
                ".",
            ],
        ] {
            for path in output(&root, &args, None)?
                .split(|b| *b == 0)
                .filter(|p| !p.is_empty())
            {
                // Manifest paths are UTF-8; an unrelated non-UTF-8 Git path
                // cannot match one and must not abort finalization.
                if let Ok(path) = std::str::from_utf8(path) {
                    pending.insert(path.to_owned());
                }
            }
        }
        let lookups: Vec<&str> = manifest
            .touched
            .iter()
            .filter(|relative| {
                manifest.after.contains_key(*relative)
                    && resolve_repo_path(&root, relative).is_ok()
            })
            .map(String::as_str)
            .collect();
        let entries = tree_entries(&root, &current_head, &lookups)?;
        let mut blobs = FilteredBlobs::new(&root);
        let mut resolved = Vec::new();
        for relative in &manifest.touched {
            let Some(kind) = manifest.after.get(relative).copied() else {
                continue;
            };
            let result = read_after_snapshot(&dir, relative, kind);
            if result == FileState::Skipped || resolve_repo_path(&root, relative).is_err() {
                continue;
            }
            let entry = entries.get(relative);
            let matches = if let Some(header) = entry {
                let fields: Vec<_> = header.split_whitespace().collect();
                if fields.len() != 4 || !matches!(fields[0], "100644" | "100755") {
                    false
                } else {
                    let size = fields[3].parse::<u64>().map_err(|e| e.to_string())?;
                    if size > MAX_TEXT_FILE_BYTES {
                        continue;
                    }
                    let filter_path = format!("{}{relative}", prefix.trim_end());
                    let bytes = blobs.read(fields[2], &filter_path)?;
                    let mode_matches = cfg!(windows)
                        || snapshot_mode(&dir.join("after"), relative, kind)
                            .is_some_and(|mode| (mode & 0o111 != 0) == (fields[0] == "100755"));
                    mode_matches && result == FileState::Contents(bytes)
                }
            } else {
                result == FileState::Missing
            };
            if matches
                || (!pending.contains(relative)
                    && (entry.is_some() || manifest.tracked.contains(relative)))
            {
                resolved.push(relative.clone());
            }
        }
        // HEAD can move independently of our checkpoint gate. Do not persist
        // conclusions assembled across two different commits.
        if head(&root).as_deref() != Some(current_head.as_str()) {
            return Ok(());
        }
        if !resolved.is_empty() {
            for relative in resolved {
                release_path(&mut manifest, &relative);
            }
            write_manifest(&dir, &manifest)?;
        }
        Ok(())
    }
    fn active_turns(&self, session_id: &str, cwd: &str) -> Result<Vec<(PathBuf, Turn)>, String> {
        let mut turns = Vec::new();
        let entries = match std::fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(turns),
            Err(error) => return Err(error.to_string()),
        };
        let mut known = LockMap::new();
        let mut existing = HashSet::new();
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let session = entry.file_name().to_string_lossy().into_owned();
            // Finder/Explorer metadata and scratch files are not session records.
            // Do not follow symlinks into another checkpoint store either.
            if validate_id(&session, "session").is_err()
                || !entry.file_type().map_err(|e| e.to_string())?.is_dir()
            {
                continue;
            }
            existing.insert(session.clone());
            #[cfg(test)]
            {
                self.active_turn_index.lock().unwrap().metadata_checks += 1;
            }
            let fingerprint = turn_fingerprint(&entry.path().join("turn.json"))?
                .unwrap_or_else(|| "missing".into());
            let unchanged = self
                .active_turn_index
                .lock()
                .map_err(|_| "Checkpoint active index poisoned")?
                .fingerprints
                .get(&session)
                == Some(&fingerprint);
            if !unchanged {
                let turn = read_turn(&entry.path())?;
                let mut index = self
                    .active_turn_index
                    .lock()
                    .map_err(|_| "Checkpoint active index poisoned")?;
                #[cfg(test)]
                {
                    index.payload_reads += 1;
                }
                if let Some(turn) = turn.filter(|turn| turn.active) {
                    index.legacy.insert(session.clone(), turn.cwd);
                } else {
                    index.legacy.remove(&session);
                }
            }
            // Overflow is verified uncached instead of retaining unbounded names.
            if known.len() < 32_768 {
                known.insert(session, fingerprint);
            }
        }
        let mut candidates: BTreeSet<String> = {
            let mut index = self
                .active_turn_index
                .lock()
                .map_err(|_| "Checkpoint active index poisoned")?;
            index.legacy.retain(|session, _| existing.contains(session));
            index.fingerprints = known;
            index
                .legacy
                .iter()
                .filter(|(_, root)| overlap(cwd, root))
                .map(|(session, _)| session.clone())
                .collect()
        };
        candidates.extend(leases::sessions(&self.leases, "native", cwd)?);
        for session in candidates {
            if session == session_id {
                continue;
            }
            let dir = self.session_dir(&session);
            #[cfg(test)]
            {
                self.active_turn_index.lock().unwrap().payload_reads += 1;
            }
            if let Some(turn) = read_turn(&dir)?.filter(|turn| turn.active) {
                if overlap(cwd, &turn.cwd) {
                    turns.push((dir, turn));
                }
            } else {
                self.active_turn_index
                    .lock()
                    .map_err(|_| "Checkpoint active index poisoned")?
                    .legacy
                    .remove(&session);
            }
        }
        Ok(turns)
    }
    pub(super) fn turn_review_ready(&self, session_id: &str, cwd: &str) -> Result<(), String> {
        if let Some(turn) =
            read_turn(&self.session_dir(session_id))?.filter(|t| same_cwd(&t.cwd, cwd))
        {
            if let Some(error) = turn.error {
                // The bracketed codes are typed markers the review card reads; keep the legacy text before them.
                return Err(format!(
                    "Workspace checkpoint failed: {error} [CHECKPOINT_FAILED]"
                ));
            }
            if turn.active {
                return Err(
                    "Workspace checkpoint is still recording this turn [CHECKPOINT_RECORDING]"
                        .into(),
                );
            }
        }
        Ok(())
    }
    pub(super) fn turn_undo_safe(&self, session_id: &str, cwd: &str) -> Result<bool, String> {
        let turn = read_turn(&self.session_dir(session_id))?;
        let safe = turn.filter(|t| same_cwd(&t.cwd, cwd)).is_none_or(|t| {
            !t.active && !t.shared && t.error.is_none() && t.head == head(Path::new(cwd))
        });
        Ok(safe
            && self.active_turns(session_id, cwd)?.is_empty()
            && !leases::active(&self.leases, cwd)?)
    }
    pub(super) fn begin_turn(&self, session_id: &str, cwd: &str, id: &str) -> Result<(), String> {
        if let Some(previous) = read_turn(&self.session_dir(session_id))? {
            if previous.active && (previous.id != id || !same_cwd(&previous.cwd, cwd)) {
                // Settle membership in the previous checkout before ensure changes its manifest.
                let _ = self.finish_turn(session_id, &previous.cwd, &previous.id, true);
                leases::release(&self.leases, session_id, &previous.id)?;
            }
        }
        leases::publish(&self.leases, session_id, id, cwd)
            .map_err(|e| format!("checkpoint-coordination: {e}"))?;
        let result = self.begin_turn_inner(session_id, cwd, id);
        if let Err(error) = &result {
            let failed = Turn {
                id: id.into(),
                cwd: cwd.into(),
                before: None,
                head: head(Path::new(cwd)),
                active: true,
                shared: true,
                error: Some(error.clone()),
                prepared_before: BTreeSet::new(),
                dirty_before: BTreeMap::new(),
                captured: BTreeSet::new(),
            };
            save_turn(&self.session_dir(session_id), &failed)?;
        }
        result
    }
    fn begin_turn_inner(&self, session_id: &str, cwd: &str, id: &str) -> Result<(), String> {
        self.ensure_timed(session_id, cwd)?;
        let root = project_root(cwd)?;
        if !has_git_marker(&root)? {
            save_turn(
                &self.session_dir(session_id),
                &Turn {
                    id: id.into(),
                    cwd: cwd.into(),
                    before: None,
                    head: None,
                    active: true,
                    shared: leases::shared(&self.leases, session_id, id)?,
                    error: None,
                    prepared_before: BTreeSet::new(),
                    dirty_before: BTreeMap::new(),
                    captured: BTreeSet::new(),
                },
            )?;
            return Ok(());
        }
        let dir = self.session_dir(session_id);
        let previous = read_turn(&dir)?;
        if let Some(previous) = &previous {
            if previous.active && previous.id == id {
                return previous.error.clone().map_or(Ok(()), Err);
            }
            if previous.active {
                // A restarted caller cannot prove the crashed turn's ownership.
                self.finish_turn(session_id, cwd, &previous.id, true)?;
            }
        }
        self.retire_resolved_paths(session_id, cwd)?;
        let has_owned_changes = self
            .load_matching(session_id, cwd)?
            .is_some_and(|m| !m.touched.is_empty());
        let prepared_before = self
            .load_matching(session_id, cwd)?
            .map(|m| m.prepared)
            .unwrap_or_default();
        let mut dirty_before = BTreeMap::new();
        if let Some(mut manifest) = self.load_matching(session_id, cwd)? {
            for path in &manifest.touched {
                if !after_matches_worktree(&dir, &root, &manifest, path) {
                    manifest.diverged.insert(path.clone());
                }
            }
            let dirty = git_diff_files_for(&root).files;
            if dirty.len() > MAX_SNAPSHOT_FILES {
                return Err("Too many dirty files for checkpoint".into());
            }
            for file in dirty {
                let relative = resolve_repo_path(&root, &file.relative)?;
                dirty_before.insert(
                    relative.clone(),
                    snapshot_file_at(&dir.join("turn-files"), &root, &relative)?,
                );
                if !manifest.prepared.contains(&relative) {
                    manifest
                        .files
                        .insert(relative.clone(), snapshot_file(&dir, &root, &relative)?);
                }
            }
            write_manifest(&dir, &manifest)?;
        }
        let mut turn = Turn {
            id: id.into(),
            cwd: cwd.into(),
            before: None,
            head: if has_owned_changes {
                previous
                    .as_ref()
                    .map(|t| t.head.clone())
                    .unwrap_or_else(|| head(&root))
            } else {
                head(&root)
            },
            active: true,
            shared: has_owned_changes && previous.as_ref().is_some_and(|t| t.shared),
            error: None,
            prepared_before,
            dirty_before,
            captured: BTreeSet::new(),
        };
        save_turn(&dir, &turn)?;
        let capture = (|| {
            turn.shared |= leases::shared(&self.leases, session_id, id)?;
            for (other_dir, mut other) in self.active_turns(session_id, cwd)? {
                turn.shared = true;
                other.shared = true;
                save_turn(&other_dir, &other)?;
            }
            tree(&root, &dir, id, "before", true)
        })();
        match capture {
            Ok(before) => turn.before = Some(before),
            Err(error) => turn.error = Some(error),
        }
        turn.shared |= read_turn(&dir)?.is_some_and(|t| t.shared);
        save_turn(&dir, &turn)?;
        turn.error.map_or(Ok(()), Err)
    }
    pub(super) fn finish_turn(
        &self,
        session_id: &str,
        cwd: &str,
        id: &str,
        interrupted: bool,
    ) -> Result<(), String> {
        let dir = self.session_dir(session_id);
        let Some(mut turn) =
            read_turn(&dir)?.filter(|t| t.active && t.id == id && same_cwd(&t.cwd, cwd))
        else {
            leases::release(&self.leases, session_id, id)?;
            return Ok(());
        };
        let ambiguous = leases::shared(&self.leases, session_id, id)?;
        turn.shared |= ambiguous;
        turn.shared |= interrupted;
        let result = (|| {
            if turn.before.is_none() && turn.error.is_none() {
                return Ok(());
            }
            let before = turn.before.as_deref().ok_or_else(|| {
                turn.error
                    .clone()
                    .unwrap_or_else(|| "Missing turn baseline".into())
            })?;
            let root = project_root(cwd)?;
            let after = tree(&root, &dir, id, "after", false)?;
            let changed = output(
                &root,
                &[
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-renames",
                    "--relative",
                    "--name-only",
                    "-z",
                    before,
                    &after,
                    "--",
                    ".",
                ],
                None,
            )?;
            let mut manifest = self
                .load_matching(session_id, cwd)?
                .ok_or("Missing checkpoint manifest")?;
            let paths = changed
                .split(|b| *b == 0)
                .filter(|p| !p.is_empty())
                // Compare raw Git path bytes before decoding: unrelated Unix names
                // need not be UTF-8 and must never alias a captured name.
                .filter(|path| turn_paths::includes(path, &turn.captured, ambiguous))
                // The manifest keys paths by String. A non-UTF-8 name cannot be
                // represented there (and lossy decoding could alias another file),
                // so skip it with a warning instead of failing the whole finalize.
                .filter_map(|p| match String::from_utf8(p.to_vec()) {
                    Ok(path) => Some(path),
                    Err(_) => {
                        log::warn!(
                            "Checkpoint skipped a changed path that is not valid UTF-8 for session {session_id}"
                        );
                        None
                    }
                })
                .collect::<Vec<_>>();
            if paths.len() > MAX_SNAPSHOT_FILES {
                return Err("Too many changed files for workspace checkpoint".into());
            }
            let mut relatives = Vec::with_capacity(paths.len());
            for path in &paths {
                let relative = resolve_repo_path(&root, path)?;
                if !path_contains_symlink(&root, &relative) {
                    relatives.push(relative);
                }
            }
            let lookups: Vec<&str> = relatives
                .iter()
                .filter(|r| !(turn.captured.contains(*r) && manifest.prepared.contains(*r)))
                .map(String::as_str)
                .collect();
            let entries = tree_entries(&root, before, &lookups)?;
            let mut blobs = FilteredBlobs::new(&root);
            for relative in relatives {
                if turn.captured.contains(&relative) && manifest.prepared.contains(&relative) {
                    if manifest.after.get(&relative).is_some_and(|kind| {
                        read_after_snapshot(&dir, &relative, *kind)
                            != read_worktree(&root, &relative)
                    }) {
                        manifest.undo_blocked.insert(relative.clone());
                    }
                    // Keep the tool's before/after pair, including a new file's
                    // missing before state. Later edits belong to their writer.
                    continue;
                }
                let mut before_mode;
                let state = if let Some(header) = entries.get(&relative) {
                    let mut fields = header.split_whitespace();
                    let mode = fields.next().ok_or("Invalid checkpoint mode")?;
                    let _kind = fields.next();
                    let oid = fields.next().ok_or("Invalid checkpoint object")?;
                    if !matches!(mode, "100644" | "100755") {
                        continue;
                    }
                    before_mode = Some(if mode == "100755" { 0o755 } else { 0o644 });
                    let size = fields
                        .next()
                        .ok_or("Invalid checkpoint size")?
                        .parse::<u64>()
                        .map_err(|e| e.to_string())?;
                    if size > MAX_TEXT_FILE_BYTES {
                        return Err("Checkpoint file is too large".into());
                    }
                    if !manifest.prepared.contains(&relative)
                        && manifest.files.contains_key(&relative)
                    {
                        before_mode =
                            snapshot_mode(&dir.join("files"), &relative, manifest.files[&relative]);
                        read_snapshot(&dir, &relative, manifest.files[&relative])
                    } else {
                        FileState::Contents(blobs.read(oid, &relative)?)
                    }
                } else {
                    before_mode = None;
                    FileState::Missing
                };
                let final_state = read_worktree(&root, &relative);
                if turn.captured.contains(&relative)
                    && manifest.after.get(&relative).is_some_and(|kind| {
                        read_after_snapshot(&dir, &relative, *kind) != final_state
                    })
                {
                    manifest.undo_blocked.insert(relative.clone());
                }
                if !turn.prepared_before.contains(&relative) {
                    let state = if let Some(kind) = turn.dirty_before.get(&relative) {
                        before_mode = snapshot_mode(&dir.join("turn-files"), &relative, *kind);
                        read_snapshot_at(&dir.join("turn-files"), &relative, *kind)
                    } else {
                        state
                    };
                    let destination = state_blob_path(&dir.join("files"), &relative)?;
                    if let Some(parent) = destination.parent() {
                        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                    }
                    let kind = match &state {
                        FileState::Missing => {
                            std::fs::write(&destination, []).map_err(|e| e.to_string())?;
                            SnapshotKind::Missing
                        }
                        FileState::Contents(bytes) => {
                            std::fs::write(&destination, bytes).map_err(|e| e.to_string())?;
                            SnapshotKind::Contents
                        }
                        FileState::Skipped => SnapshotKind::Skipped,
                    };
                    manifest.files.insert(relative.clone(), kind);
                    set_file_mode(&destination, before_mode)?;
                    manifest.prepared.insert(relative.clone());
                }
                // Shared/interrupted ownership disables Undo through the turn
                // guard. Its captured before/after diff remains readable.
                manifest.touched.insert(relative.clone());
                manifest.after.insert(
                    relative.clone(),
                    snapshot_after_file(&dir, &root, &relative)?,
                );
            }
            manifest.tracked.extend(paths_in_head(&root, &paths));
            if let Some(stats) = batch_session_stats(&dir, &manifest, &paths) {
                for path in &paths {
                    manifest.stats.remove(path);
                    if let Some(value) = stats.get(path) {
                        manifest.stats.insert(path.clone(), value.clone());
                    }
                }
            }
            write_manifest(&dir, &manifest)
        })();
        turn.active = false;
        if turn.before.is_some() {
            // Earlier turns' baselines are settled; only this turn's ref stays.
            if let (Ok(root), Ok(prefix)) = (project_root(cwd), checkpoint_ref_prefix(&dir)) {
                drop_checkpoint_refs(&root, &prefix, Some(&format!("{prefix}{id}/")));
            }
        }
        turn.shared |= leases::shared(&self.leases, session_id, id)?;
        if let Err(error) = &result {
            turn.error = Some(error.clone());
        }
        save_turn(&dir, &turn)?;
        leases::release(&self.leases, session_id, id)?;
        result
    }
    /// Synchronous recovery for tests; production startup uses `plan_recovery`.
    #[cfg(test)]
    pub(super) fn recover_interrupted_turns(&self) {
        self.plan_recovery().run();
    }

    /// Git-free scan of the sessions with an active turn. Active turns are
    /// registered with the barrier here, so commands arriving after this call
    /// already wait. Only marked sessions are opened; the first launch with the
    /// index has no markers yet and walks every record once to build them.
    pub(super) fn plan_recovery(&self) -> RecoveryPlan {
        let mut plan = RecoveryPlan {
            store: self.clone(),
            active: Vec::new(),
            stale: Vec::new(),
            #[cfg(test)]
            records_read: 0,
        };
        let marked = if active_sessions::ready(&self.root) {
            active_sessions::sessions(&self.root)
                .map_err(|error| log::warn!("Checkpoint active index unreadable: {error}"))
                .ok()
        } else {
            None
        };
        let building = marked.is_none();
        let candidates = match marked {
            Some(sessions) => sessions,
            None => {
                let Ok(entries) = std::fs::read_dir(&self.root) else {
                    return plan;
                };
                entries
                    .flatten()
                    .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                    .map(|entry| entry.file_name().to_string_lossy().into_owned())
                    .filter(|session| validate_id(session, "session").is_ok())
                    .collect()
            }
        };
        let mut indexed = true;
        for session in candidates {
            let dir = self.session_dir(&session);
            #[cfg(test)]
            {
                plan.records_read += 1;
            }
            match read_turn(&dir) {
                Ok(Some(turn)) if turn.active => {
                    if building {
                        indexed &= mark_for_index(&dir);
                    }
                    let ticket = self.barrier.register(&session, &turn.cwd);
                    plan.active.push((ticket, session, turn));
                }
                Ok(Some(_) | None) if !building => plan.stale.push(session),
                Ok(Some(_) | None) => {}
                Err(error) => {
                    log::warn!(
                        "Checkpoint record for session {session} is unreadable and was not recovered: {error}"
                    );
                    // Its state is unknown, so it stays a candidate at every launch.
                    if building {
                        indexed &= mark_for_index(&dir);
                    }
                }
            }
        }
        if building && indexed {
            if let Err(error) = active_sessions::mark_ready(&self.root) {
                log::warn!("Checkpoint active index was not completed: {error}");
            }
        }
        plan
    }

    /// Deletes snapshot directories whose session no longer exists. Deleting a
    /// conversation never released them, so they piled up by the hundred
    /// thousand files. Recent and active-turn directories are left alone: a
    /// session may hold a checkpoint shortly before its first save.
    pub(crate) fn prune_orphans(
        &self,
        known_sessions: &HashSet<String>,
        min_age: std::time::Duration,
    ) -> usize {
        let Ok(entries) = std::fs::read_dir(&self.root) else {
            return 0;
        };
        let now = std::time::SystemTime::now();
        let mut removed = 0;
        for entry in entries.flatten() {
            let session = entry.file_name().to_string_lossy().into_owned();
            if validate_id(&session, "session").is_err()
                || known_sessions.contains(&session)
                || !entry.file_type().is_ok_and(|kind| kind.is_dir())
            {
                continue;
            }
            let dir = entry.path();
            let old_enough = |dir: &Path| {
                std::fs::metadata(dir)
                    .and_then(|meta| meta.modified())
                    .ok()
                    .and_then(|modified| now.duration_since(modified).ok())
                    .is_some_and(|age| age >= min_age)
            };
            if !dir.is_dir() || !old_enough(&dir) {
                continue;
            }
            let result = self.exclusive(&session, &[], |_| {
                // Re-check under the session gate: a turn may have begun since.
                let turn = match read_turn(&dir) {
                    Ok(turn) if old_enough(&dir) && !turn.as_ref().is_some_and(|t| t.active) => {
                        turn
                    }
                    _ => return Ok(false),
                };
                discard_session_dir(&dir, turn)?;
                Ok(true)
            });
            if matches!(result, Ok(true)) {
                removed += 1;
            }
        }
        removed
    }

    /// Keeps the checkpoint store inside a total size and idle-age budget across
    /// sessions (each session is already capped on its own). Oldest idle sessions go
    /// first and a session with an active turn is never touched. Sessions used within
    /// `MIN_EVICT_IDLE` only lose their rebuildable baseline cache. Returns freed bytes.
    pub(crate) fn enforce_budget(&self, max_bytes: u64, max_idle: std::time::Duration) -> u64 {
        const MIN_EVICT_IDLE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);
        struct Entry {
            session: String,
            dir: PathBuf,
            last_used: std::time::SystemTime,
            bytes: u64,
        }
        let Ok(entries) = std::fs::read_dir(&self.root) else {
            return 0;
        };
        let now = std::time::SystemTime::now();
        let idle_of =
            |last_used: std::time::SystemTime| now.duration_since(last_used).unwrap_or_default();
        let mut total = 0u64;
        let mut idle = Vec::new();
        for entry in entries.flatten() {
            let session = entry.file_name().to_string_lossy().into_owned();
            if validate_id(&session, "session").is_err()
                || !entry.file_type().is_ok_and(|kind| kind.is_dir())
            {
                continue;
            }
            let dir = entry.path();
            let bytes = file_revert::dir_bytes(&dir);
            total = total.saturating_add(bytes);
            // An unreadable record is never evicted: its state is unknown.
            let active = read_turn(&dir).map_or(true, |turn| turn.is_some_and(|t| t.active))
                || file_revert::has_active_files_turn(&dir).unwrap_or(true);
            if active {
                continue;
            }
            idle.push(Entry {
                session,
                last_used: last_activity(&dir),
                dir,
                bytes,
            });
        }
        let start_total = total;
        idle.sort_by_key(|entry| entry.last_used);
        let mut evicted = HashSet::new();
        let evict_whole = |entry: &Entry, total: &mut u64| {
            let result = self.exclusive(&entry.session, &[], |_| {
                // Re-check under the session gate: a turn may have begun since.
                let turn = match read_turn(&entry.dir) {
                    Ok(turn)
                        if !turn.as_ref().is_some_and(|t| t.active)
                            && !file_revert::has_active_files_turn(&entry.dir).unwrap_or(true) =>
                    {
                        turn
                    }
                    _ => return Ok(false),
                };
                discard_session_dir(&entry.dir, turn)?;
                Ok(true)
            });
            match result {
                Ok(true) => {
                    *total = total.saturating_sub(entry.bytes);
                    true
                }
                Ok(false) => false,
                Err(error) => {
                    log::warn!("budget eviction of {} failed: {error}", entry.session);
                    false
                }
            }
        };
        // Age first: nothing keeps history of a session idle for months.
        for entry in &idle {
            if idle_of(entry.last_used) >= max_idle && evict_whole(entry, &mut total) {
                evicted.insert(entry.session.clone());
            }
        }
        // Then size, cheapest loss first: rebuildable baseline caches, oldest session first.
        for entry in &idle {
            if total <= max_bytes {
                break;
            }
            if evicted.contains(&entry.session) {
                continue;
            }
            let freed = self
                .exclusive(&entry.session, &[], |_| {
                    file_revert::drop_baseline_cache(&entry.dir)
                })
                .unwrap_or(0);
            total = total.saturating_sub(freed);
        }
        for entry in &idle {
            if total <= max_bytes {
                break;
            }
            if evicted.contains(&entry.session) || idle_of(entry.last_used) < MIN_EVICT_IDLE {
                continue;
            }
            if evict_whole(entry, &mut total) {
                evicted.insert(entry.session.clone());
            }
        }
        if total > max_bytes {
            log::warn!(
                "store is {} MiB, over its {} MiB budget; recent or active sessions are kept",
                total >> 20,
                max_bytes >> 20
            );
        }
        start_total.saturating_sub(total)
    }
}

/// Removes a session's snapshot directory together with the Git refs that kept its
/// trees alive. The caller holds the session gate and has checked there is no active turn.
fn discard_session_dir(dir: &Path, turn: Option<Turn>) -> Result<(), String> {
    if let (Some(turn), Ok(prefix)) = (turn, checkpoint_ref_prefix(dir)) {
        if let Ok(root) = project_root(&turn.cwd) {
            drop_checkpoint_refs(&root, &prefix, None);
        }
    }
    std::fs::remove_dir_all(dir).map_err(|e| e.to_string())
}

/// Latest write to any record of the session (the directory mtime alone misses
/// in-place rewrites of nested files).
fn last_activity(dir: &Path) -> std::time::SystemTime {
    ["turn.json", "manifest.json", "files-history.json"]
        .iter()
        .filter_map(|name| {
            std::fs::metadata(dir.join(name))
                .and_then(|meta| meta.modified())
                .ok()
        })
        .chain(std::fs::metadata(dir).and_then(|meta| meta.modified()).ok())
        .max()
        .unwrap_or(std::time::UNIX_EPOCH)
}

#[cfg(test)]
mod active_index_tests {
    use super::*;

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Scratch, CheckpointStore) {
        let root =
            std::env::temp_dir().join(format!("bycoda-checkpoint-index-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        (Scratch(root.clone()), CheckpointStore::new(root))
    }
    fn inactive() -> String {
        r#"{"id":"old","cwd":"/project","before":null,"head":null,"active":false,"shared":false,"error":null}"#.into()
    }

    #[test]
    fn checkpoint_active_index_checks_metadata_without_reparsing_archive_payloads() {
        for count in [10, 1000, 10_000] {
            let (_scratch, store) = fixture();
            let bytes = inactive();
            for index in 0..count {
                let dir = store.root.join(format!("history-{index}"));
                std::fs::create_dir(&dir).unwrap();
                std::fs::write(dir.join("turn.json"), &bytes).unwrap();
            }
            // The optimization targets archived records. Fresh Windows records
            // are deliberately verified while their change-time tick is recent.
            #[cfg(windows)]
            std::thread::sleep(std::time::Duration::from_millis(2100));
            assert!(store.active_turns("reader", "/project").unwrap().is_empty());
            let before = {
                let index = store.active_turn_index.lock().unwrap();
                (index.payload_reads, index.metadata_checks)
            };
            assert_eq!(before.0, count);
            assert!(store.active_turns("reader", "/project").unwrap().is_empty());
            let index = store.active_turn_index.lock().unwrap();
            assert_eq!(index.payload_reads - before.0, 0);
            assert_eq!(index.metadata_checks - before.1, count);
            eprintln!(
                "checkpoint index history={count} warm payload reads=0 metadata checks={count}"
            );
        }
    }

    #[test]
    fn checkpoint_active_index_detects_replaced_legacy_records_without_leases() {
        let (_scratch, store) = fixture();
        let dir = store.root.join("legacy");
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("turn.json");
        let old = inactive();
        std::fs::write(&path, &old).unwrap();
        assert!(store.active_turns("reader", "/project").unwrap().is_empty());
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        let next = old.replace("\"active\":false", "\"active\":true ");
        assert_eq!(next.len(), old.len());
        let replacement = dir.join("replacement.tmp");
        std::fs::write(&replacement, next).unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&replacement)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        std::fs::rename(&replacement, &path).unwrap();
        assert_eq!(store.active_turns("reader", "/project").unwrap().len(), 1);
        std::fs::write(&path, &old).unwrap();
        assert!(store.active_turns("reader", "/project").unwrap().is_empty());
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        std::fs::write(&path, old.replace("\"active\":false", "\"active\":true ")).unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert_eq!(store.active_turns("reader", "/project").unwrap().len(), 1);
        std::fs::write(&path, "broken json").unwrap();
        assert!(store.active_turns("reader", "/project").is_err());
    }
}

#[tauri::command]
pub async fn session_checkpoint_begin_turn(
    store: State<'_, CheckpointStore>,
    session_id: String,
    cwd: String,
    turn_id: String,
    user_block_id: Option<String>,
    experimental_exact_git_rewind: Option<bool>,
) -> Result<(), String> {
    validate_id(&session_id, "session")?;
    validate_id(&turn_id, "turn")?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Another session's capture in the same checkout must not stall this send
        // indefinitely. Past the bound the turn runs without a file baseline: undo for
        // this message is unavailable, no data is touched.
        let result = store.exclusive_until(
            &session_id,
            &[&cwd],
            Some(Instant::now() + BEGIN_GATE_WAIT),
            |s| {
                s.begin_checkpoint_turn(
                    &session_id,
                    &cwd,
                    &turn_id,
                    user_block_id.as_deref().unwrap_or(&turn_id),
                    experimental_exact_git_rewind.unwrap_or(false),
                )
            },
        );
        match result {
            Err(error) if error.contains(CHECKPOINT_BUSY) => {
                log::warn!(
                    "begin skipped for turn {turn_id}: checkpoint busy for over {}s; file history is unavailable for this message",
                    BEGIN_GATE_WAIT.as_secs()
                );
                Ok(())
            }
            other => other,
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn session_checkpoint_finish_turn(
    store: State<'_, CheckpointStore>,
    session_id: String,
    cwd: String,
    turn_id: String,
    interrupted: Option<bool>,
) -> Result<(), String> {
    validate_id(&session_id, "session")?;
    validate_id(&turn_id, "turn")?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.exclusive(&session_id, &[&cwd], |s| {
            s.finish_checkpoint_turn(&session_id, &cwd, &turn_id, interrupted.unwrap_or(false))
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
